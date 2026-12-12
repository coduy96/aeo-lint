import dns from 'node:dns/promises';
import net from 'node:net';

const ALLOWED_PORTS = new Set([80, 443]);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  '169.254.169.254',
]);

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function inIpv4Cidr(ipInt: number, baseStr: string, prefixLen: number): boolean {
  const baseInt = parseIpv4ToInt(baseStr);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateIpv4(ip: string): boolean {
  const ipInt = parseIpv4ToInt(ip);
  if (ipInt === null) return true;
  return (
    inIpv4Cidr(ipInt, '0.0.0.0', 8) || // "this" network
    inIpv4Cidr(ipInt, '10.0.0.0', 8) || // RFC 1918
    inIpv4Cidr(ipInt, '100.64.0.0', 10) || // CGNAT RFC 6598
    inIpv4Cidr(ipInt, '127.0.0.0', 8) || // Loopback
    inIpv4Cidr(ipInt, '169.254.0.0', 16) || // Link-local / cloud metadata
    inIpv4Cidr(ipInt, '172.16.0.0', 12) || // RFC 1918
    inIpv4Cidr(ipInt, '192.0.0.0', 24) || // IETF protocol assignments
    inIpv4Cidr(ipInt, '192.0.2.0', 24) || // TEST-NET-1
    inIpv4Cidr(ipInt, '192.168.0.0', 16) || // RFC 1918
    inIpv4Cidr(ipInt, '198.18.0.0', 15) || // Benchmarking
    inIpv4Cidr(ipInt, '198.51.100.0', 24) || // TEST-NET-2
    inIpv4Cidr(ipInt, '203.0.113.0', 24) || // TEST-NET-3
    inIpv4Cidr(ipInt, '224.0.0.0', 4) || // Multicast
    inIpv4Cidr(ipInt, '240.0.0.0', 4) // Reserved / broadcast
  );
}

function expandIpv6ToHextets(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const ipv4Part = ip.slice(lastColon + 1);
    const v4Int = parseIpv4ToInt(ipv4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const parsed = parseSide(doubleColonParts[0] ?? '');
    return parsed && parsed.length === 8 ? parsed : null;
  }

  const left = parseSide(doubleColonParts[0] ?? '');
  const right = parseSide(doubleColonParts[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateIpv6(rawIp: string): boolean {
  const hextets = expandIpv6ToHextets(rawIp);
  if (!hextets) return true; // Fail closed on unparseable IPv6

  // ::ffff:0:0/96 (IPv4-mapped IPv6): evaluate embedded IPv4
  const isV4Mapped =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff;
  if (isV4Mapped) {
    const h6 = hextets[6] ?? 0;
    const h7 = hextets[7] ?? 0;
    const ipv4Str = `${(h6 >>> 8) & 0xff}.${h6 & 0xff}.${(h7 >>> 8) & 0xff}.${h7 & 0xff}`;
    return isPrivateIpv4(ipv4Str);
  }

  const h0 = hextets[0] ?? 0;
  const h1 = hextets[1] ?? 0;
  const h2 = hextets[2] ?? 0;

  // Block all non-global-unicast IPv6 outside 2000::/3 (covers ::/96, ::1,
  // 64:ff9b::/96, 64:ff9b:1::/48, ::ffff:0:0:0/96, 100::/64, fc00::/7, fe80::/10, fec0::/10, ff00::/8)
  if ((h0 & 0xe000) !== 0x2000) return true;

  // Block special-purpose ranges inside 2000::/3
  if (h0 === 0x2001 && h1 === 0x0000) return true; // Teredo 2001::/32
  if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0x0000) return true; // Benchmarking 2001:2::/48
  if (h0 === 0x2001 && (h1 & 0xfff0) === 0x0010) return true; // ORCHID 2001:10::/28
  if (h0 === 0x2001 && (h1 & 0xfff0) === 0x0020) return true; // ORCHIDv2 2001:20::/28
  if (h0 === 0x2001 && h1 === 0x0db8) return true; // Documentation 2001:db8::/32
  if (h0 === 0x2002) return true; // 6to4 2002::/16

  return false;
}

export function isPrivateIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(normalized);
  if (version === 4) return isPrivateIpv4(normalized);
  if (version === 6) return isPrivateIpv6(normalized);
  return true;
}

export async function assertSafePublicHttpUrl(
  rawUrl: string,
  options: { checkDns?: boolean; allowPrivateNetwork?: boolean } = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }

  if (options.allowPrivateNetwork) {
    return parsed;
  }

  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : parsed.protocol === 'https:'
      ? 443
      : 80;
  if (!ALLOWED_PORTS.has(port)) {
    throw new Error(`Blocked non-standard port: ${port}`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    throw new Error(`Blocked non-public hostname: ${parsed.hostname}`);
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error(`Blocked private or loopback IP address: ${host}`);
    }
    return parsed;
  }

  if (options.checkDns) {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) {
      throw new Error(`DNS resolution returned no addresses for ${host}`);
    }
    for (const record of records) {
      if (isPrivateIp(record.address)) {
        throw new Error(`Blocked DNS-resolved private IP (${record.address}) for ${host}`);
      }
    }
  }

  return parsed;
}

export interface SafeFetchLocalOptions {
  fetchFn?: typeof fetch;
  method?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  checkDns?: boolean;
  allowPrivateNetwork?: boolean;
}

/**
 * Fetches a URL using manual redirect hopping (max 3 hops) with per-hop SSRF
 * validation and a single unified timeout budget.
 */
export async function safeFetchLocal(
  rawUrl: string,
  options: SafeFetchLocalOptions = {}
): Promise<Response> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const deadline = Date.now() + timeoutMs;

  let currentUrl = rawUrl;
  let currentMethod = options.method ?? 'GET';

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safeUrl = await assertSafePublicHttpUrl(currentUrl, {
      checkDns: options.checkDns,
      allowPrivateNetwork: options.allowPrivateNetwork,
    });

    const remainingMs = Math.max(100, deadline - Date.now());
    const response = await fetchFn(safeUrl.toString(), {
      method: currentMethod,
      headers: options.headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(remainingMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        return response;
      }
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects while fetching ${rawUrl}`);
      }
      currentUrl = new URL(location, safeUrl).toString();
      if (
        (response.status === 301 || response.status === 302 || response.status === 303) &&
        currentMethod !== 'HEAD'
      ) {
        currentMethod = 'GET';
      }
      continue;
    }

    return response;
  }

  throw new Error(`Too many redirects while fetching ${rawUrl}`);
}
