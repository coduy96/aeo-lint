import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { analyzeAnswerFirst } from './answer-first.js';
import { analyzeLlmsTxt } from './llms-txt.js';
import { analyzeRobotsTxt } from './robots.js';
import { analyzeSchemaAndStructure } from './schema-jsonld.js';
import type { AeoAssets, AeoAuditResult, AeoFix, AuditOptions } from './types.js';

export const UPGRADE_PROMPT =
  'Upgrade to live SERP, ChatGPT/Perplexity citations & Watchdog: run "parrotrank login" (20 free credits at parrotrank.com)';

const PRIORITY_WEIGHT: Record<AeoFix['priority'], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function sortFixes(fixes: AeoFix[]): AeoFix[] {
  return [...fixes].sort((a, b) => PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(normalized)) {
    return isPrivateIpv4(normalized);
  }
  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('::ffff:')) {
      return isPrivateIpv4(normalized.slice('::ffff:'.length));
    }
    if (
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    return false;
  }
  return false;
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
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }

  if (options.allowPrivateNetwork) {
    return parsed;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    throw new Error(`Blocked non-public hostname: ${host}`);
  }

  if (net.isIP(host.replace(/^\[|\]$/g, ''))) {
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

export async function analyzeAeoAssets(
  assets: AeoAssets,
  options: AuditOptions = {},
  source: 'directory' | 'html' | 'url' = 'html',
  targetLabel?: string
): Promise<AeoAuditResult> {
  const html = assets.html ?? '';
  const robots = analyzeRobotsTxt(assets.robotsTxt);
  const llms_txt = await analyzeLlmsTxt(assets.llmsTxt, assets.llmsFullTxt, {
    baseDir: assets.baseDir,
    baseUrl: assets.url,
    checkLinks: options.checkLinks && source === 'url',
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
  });
  const schema = analyzeSchemaAndStructure(html);
  const answer_first = analyzeAnswerFirst(html, options.targetQuery);

  const aeo_score = Math.round(
    robots.score * 0.2 +
      llms_txt.score * 0.2 +
      schema.score * 0.35 +
      answer_first.score * 0.25
  );

  const fixes = sortFixes([
    ...robots.fixes,
    ...llms_txt.fixes,
    ...schema.fixes,
    ...answer_first.fixes,
  ]);

  return {
    source,
    target: targetLabel ?? assets.url ?? assets.baseDir ?? 'inline-html',
    target_query: options.targetQuery ?? null,
    aeo_score: Math.max(0, Math.min(100, aeo_score)),
    breakdown: {
      robots_score: robots.score,
      llms_txt_score: llms_txt.score,
      schema_score: schema.score,
      answer_first_score: answer_first.score,
    },
    robots,
    llms_txt,
    schema,
    answer_first,
    fixes,
    upgrade_prompt: UPGRADE_PROMPT,
  };
}

export async function auditHtml(
  html: string,
  assets: Omit<AeoAssets, 'html'> = {},
  options: AuditOptions = {}
): Promise<AeoAuditResult> {
  return analyzeAeoAssets(
    {
      ...assets,
      html,
    },
    options,
    'html',
    assets.url ?? assets.baseDir ?? 'inline-html'
  );
}

async function readOptionalFile(candidates: string[]): Promise<string | null> {
  for (const filePath of candidates) {
    try {
      const stat = await fs.stat(filePath);
      if (stat.isFile()) {
        return await fs.readFile(filePath, 'utf8');
      }
    } catch {
      // continue to next candidate
    }
  }
  return null;
}

async function findHtmlEntryInDirectory(dir: string): Promise<string | null> {
  const directCandidates = [
    path.join(dir, 'index.html'),
    path.join(dir, 'public', 'index.html'),
    path.join(dir, 'dist', 'index.html'),
  ];
  const direct = await readOptionalFile(directCandidates);
  if (direct !== null) return direct;

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const htmlFile = entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.html'))
      .sort((a, b) => a.name.localeCompare(b.name))[0];
    if (htmlFile) {
      return await fs.readFile(path.join(dir, htmlFile.name), 'utf8');
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * 100% offline directory audit. Reads local files only and NEVER calls fetch.
 */
export async function auditDirectory(
  dir: string,
  options: AuditOptions = {}
): Promise<AeoAuditResult> {
  const resolvedDir = path.resolve(dir);
  const stat = await fs.stat(resolvedDir);

  if (stat.isFile()) {
    const parentDir = path.dirname(resolvedDir);
    const html = await fs.readFile(resolvedDir, 'utf8');
    const robotsTxt = await readOptionalFile([
      path.join(parentDir, 'robots.txt'),
      path.join(parentDir, 'public', 'robots.txt'),
    ]);
    const llmsTxt = await readOptionalFile([
      path.join(parentDir, 'llms.txt'),
      path.join(parentDir, 'public', 'llms.txt'),
    ]);
    const llmsFullTxt = await readOptionalFile([
      path.join(parentDir, 'llms-full.txt'),
      path.join(parentDir, 'public', 'llms-full.txt'),
    ]);

    return analyzeAeoAssets(
      {
        baseDir: parentDir,
        html,
        robotsTxt,
        llmsTxt,
        llmsFullTxt,
      },
      { ...options, checkLinks: false },
      'directory',
      resolvedDir
    );
  }

  if (!stat.isDirectory()) {
    throw new Error(`Target is neither a file nor directory: ${resolvedDir}`);
  }

  const [html, robotsTxt, llmsTxt, llmsFullTxt] = await Promise.all([
    findHtmlEntryInDirectory(resolvedDir),
    readOptionalFile([
      path.join(resolvedDir, 'robots.txt'),
      path.join(resolvedDir, 'public', 'robots.txt'),
    ]),
    readOptionalFile([
      path.join(resolvedDir, 'llms.txt'),
      path.join(resolvedDir, 'public', 'llms.txt'),
    ]),
    readOptionalFile([
      path.join(resolvedDir, 'llms-full.txt'),
      path.join(resolvedDir, 'public', 'llms-full.txt'),
    ]),
  ]);

  return analyzeAeoAssets(
    {
      baseDir: resolvedDir,
      html: html ?? '',
      robotsTxt,
      llmsTxt,
      llmsFullTxt,
    },
    { ...options, checkLinks: false },
    'directory',
    resolvedDir
  );
}

export const auditLocalDirectory = auditDirectory;

async function fetchOptionalText(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<string | null> {
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        'user-agent': 'aeo-lint/0.1 (+https://parrotrank.com)',
        accept: 'text/plain, text/markdown, */*;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/**
 * Direct local HTTP fetch audit ($0 COGS, zero paid providers).
 */
export async function auditUrlLocal(
  rawUrl: string,
  optionsOrFetchFn?: AuditOptions | typeof fetch
): Promise<AeoAuditResult> {
  const options: AuditOptions =
    typeof optionsOrFetchFn === 'function'
      ? { fetchFn: optionsOrFetchFn }
      : (optionsOrFetchFn ?? {});

  const usingInjectedFetch = typeof options.fetchFn === 'function';
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  const parsedUrl = await assertSafePublicHttpUrl(rawUrl, {
    checkDns: !usingInjectedFetch,
    allowPrivateNetwork: options.allowPrivateNetwork,
  });

  const origin = parsedUrl.origin;
  const htmlPromise = fetchFn(parsedUrl.toString(), {
    method: 'GET',
    headers: {
      'user-agent': 'aeo-lint/0.1 (+https://parrotrank.com)',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  const [htmlRes, robotsTxt, llmsTxt, llmsFullTxt] = await Promise.all([
    htmlPromise,
    fetchOptionalText(`${origin}/robots.txt`, fetchFn, timeoutMs),
    fetchOptionalText(`${origin}/llms.txt`, fetchFn, timeoutMs),
    fetchOptionalText(`${origin}/llms-full.txt`, fetchFn, timeoutMs),
  ]);

  if (!htmlRes.ok) {
    throw new Error(`Failed to fetch ${parsedUrl.toString()}: HTTP ${htmlRes.status}`);
  }

  const html = await htmlRes.text();

  return analyzeAeoAssets(
    {
      url: parsedUrl.toString(),
      html,
      robotsTxt,
      llmsTxt,
      llmsFullTxt,
    },
    { ...options, fetchFn },
    'url',
    parsedUrl.toString()
  );
}
