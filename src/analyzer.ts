import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { analyzeAnswerFirst } from './answer-first.js';
import { analyzeLlmsTxt } from './llms-txt.js';
import { analyzeRobotsTxt } from './robots.js';
import { analyzeSchemaAndStructure } from './schema-jsonld.js';
import { assertSafePublicHttpUrl, safeFetchLocal } from './ssrf.js';
import type { AeoAssets, AeoAuditResult, AeoFix, AuditOptions } from './types.js';

export { assertSafePublicHttpUrl } from './ssrf.js';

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

async function resolveContainedPath(
  candidatePath: string,
  rootRealPath: string
): Promise<string | null> {
  try {
    const real = await fs.realpath(candidatePath);
    if (real === rootRealPath || real.startsWith(rootRealPath + path.sep)) {
      return real;
    }
    return null;
  } catch {
    return null;
  }
}

export async function analyzeAeoAssets(
  assets: AeoAssets,
  options: AuditOptions = {},
  source: 'directory' | 'html' | 'url' = 'html',
  targetLabel?: string,
  internalFlags: { checkDns?: boolean } = {}
): Promise<AeoAuditResult> {
  const html = assets.html ?? '';
  const robots = analyzeRobotsTxt(assets.robotsTxt);
  const llms_txt = await analyzeLlmsTxt(assets.llmsTxt, assets.llmsFullTxt, {
    baseDir: assets.baseDir,
    baseUrl: assets.url,
    checkLinks: options.checkLinks && source === 'url',
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
    allowPrivateNetwork: options.allowPrivateNetwork,
    checkDns: internalFlags.checkDns,
  });

  // Parse HTML once with Cheerio and share `$` across schema and answer-first analyzers
  const $ = cheerio.load(html);
  const schema = analyzeSchemaAndStructure($);
  const answer_first = analyzeAnswerFirst($, options.targetQuery);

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

async function readOptionalFile(
  candidates: string[],
  rootRealPath: string
): Promise<string | null> {
  for (const filePath of candidates) {
    try {
      const real = await resolveContainedPath(filePath, rootRealPath);
      if (!real) continue;
      const stat = await fs.stat(real);
      if (stat.isFile()) {
        return await fs.readFile(real, 'utf8');
      }
    } catch {
      // continue to next candidate
    }
  }
  return null;
}

async function findHtmlEntryInDirectory(
  dir: string,
  rootRealPath: string
): Promise<string | null> {
  const directCandidates = [
    path.join(dir, 'index.html'),
    path.join(dir, 'public', 'index.html'),
    path.join(dir, 'dist', 'index.html'),
  ];
  const direct = await readOptionalFile(directCandidates, rootRealPath);
  if (direct !== null) return direct;

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const htmlFiles = entries
      .filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase().endsWith('.html'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const htmlFile of htmlFiles) {
      const real = await resolveContainedPath(path.join(dir, htmlFile.name), rootRealPath);
      if (!real) continue;
      const stat = await fs.stat(real);
      if (stat.isFile()) {
        return await fs.readFile(real, 'utf8');
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * 100% offline directory audit. Reads local files only (with symlink containment) and NEVER calls fetch.
 */
export async function auditDirectory(
  dir: string,
  options: AuditOptions = {}
): Promise<AeoAuditResult> {
  const resolvedDir = path.resolve(dir);
  const stat = await fs.stat(resolvedDir);

  if (stat.isFile()) {
    const parentDir = path.dirname(resolvedDir);
    const parentRealPath = await fs.realpath(parentDir);
    const containedFile = await resolveContainedPath(resolvedDir, parentRealPath);
    if (!containedFile) {
      throw new Error(`Refusing to read file outside parent directory via symlink: ${resolvedDir}`);
    }

    const html = await fs.readFile(containedFile, 'utf8');
    const robotsTxt = await readOptionalFile(
      [path.join(parentDir, 'robots.txt'), path.join(parentDir, 'public', 'robots.txt')],
      parentRealPath
    );
    const llmsTxt = await readOptionalFile(
      [path.join(parentDir, 'llms.txt'), path.join(parentDir, 'public', 'llms.txt')],
      parentRealPath
    );
    const llmsFullTxt = await readOptionalFile(
      [path.join(parentDir, 'llms-full.txt'), path.join(parentDir, 'public', 'llms-full.txt')],
      parentRealPath
    );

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

  const rootRealPath = await fs.realpath(resolvedDir);

  const [html, robotsTxt, llmsTxt, llmsFullTxt] = await Promise.all([
    findHtmlEntryInDirectory(resolvedDir, rootRealPath),
    readOptionalFile(
      [path.join(resolvedDir, 'robots.txt'), path.join(resolvedDir, 'public', 'robots.txt')],
      rootRealPath
    ),
    readOptionalFile(
      [path.join(resolvedDir, 'llms.txt'), path.join(resolvedDir, 'public', 'llms.txt')],
      rootRealPath
    ),
    readOptionalFile(
      [path.join(resolvedDir, 'llms-full.txt'), path.join(resolvedDir, 'public', 'llms-full.txt')],
      rootRealPath
    ),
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
  timeoutMs: number,
  ssrfFlags: { checkDns: boolean; allowPrivateNetwork?: boolean }
): Promise<string | null> {
  try {
    const res = await safeFetchLocal(url, {
      fetchFn,
      method: 'GET',
      headers: {
        'user-agent': 'aeo-lint/0.1 (+https://parrotrank.com)',
        accept: 'text/plain, text/markdown, */*;q=0.8',
      },
      timeoutMs,
      maxRedirects: 3,
      checkDns: ssrfFlags.checkDns,
      allowPrivateNetwork: ssrfFlags.allowPrivateNetwork,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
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
  const checkDns = !usingInjectedFetch;

  const parsedUrl = await assertSafePublicHttpUrl(rawUrl, {
    checkDns,
    allowPrivateNetwork: options.allowPrivateNetwork,
  });

  const origin = parsedUrl.origin;
  const ssrfFlags = {
    checkDns,
    allowPrivateNetwork: options.allowPrivateNetwork,
  };

  const htmlPromise = safeFetchLocal(parsedUrl.toString(), {
    fetchFn,
    method: 'GET',
    headers: {
      'user-agent': 'aeo-lint/0.1 (+https://parrotrank.com)',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    timeoutMs,
    maxRedirects: 3,
    checkDns,
    allowPrivateNetwork: options.allowPrivateNetwork,
  });

  const [htmlRes, robotsTxt, llmsTxt, llmsFullTxt] = await Promise.all([
    htmlPromise,
    fetchOptionalText(`${origin}/robots.txt`, fetchFn, timeoutMs, ssrfFlags),
    fetchOptionalText(`${origin}/llms.txt`, fetchFn, timeoutMs, ssrfFlags),
    fetchOptionalText(`${origin}/llms-full.txt`, fetchFn, timeoutMs, ssrfFlags),
  ]);

  if (!htmlRes.ok) {
    await htmlRes.body?.cancel().catch(() => undefined);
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
    parsedUrl.toString(),
    { checkDns }
  );
}
