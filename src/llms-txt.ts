import fs from 'node:fs';
import path from 'node:path';
import { safeFetchLocal } from './ssrf.js';
import type { AeoFix, LlmsTxtAnalysis, LlmsTxtLink } from './types.js';

export interface AnalyzeLlmsOptions {
  baseDir?: string;
  baseUrl?: string;
  checkLinks?: boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
  checkDns?: boolean;
}

const MAX_LLMS_LINES = 10_000;
const MAX_LINE_LENGTH = 4_096;

// Bounded, non-backtracking Markdown link matcher (prevents O(N^2) ReDoS on repeated `[`)
const MARKDOWN_LINK_RE =
  /(?<!!)\[([^[\]\r\n]{1,512})\]\(([^)\s\r\n]{1,2048})(?:\s+"[^"\r\n]{0,512}")?\)/g;

function stripQueryAndHash(target: string): string {
  const hashIdx = target.indexOf('#');
  const noHash = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
  const queryIdx = noHash.indexOf('?');
  return queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash;
}

function isRemoteUrl(target: string): boolean {
  return target.startsWith('http://') || target.startsWith('https://');
}

function existsWithinRealBase(candidatePath: string, resolvedBaseReal: string): boolean {
  try {
    const real = fs.realpathSync(candidatePath);
    return real === resolvedBaseReal || real.startsWith(resolvedBaseReal + path.sep);
  } catch {
    return false;
  }
}

export async function analyzeLlmsTxt(
  llmsTxt: string | null | undefined,
  llmsFullTxt: string | null | undefined,
  options: AnalyzeLlmsOptions = {}
): Promise<LlmsTxtAnalysis> {
  const fixes: AeoFix[] = [];
  const fullPresent = Boolean(llmsFullTxt && llmsFullTxt.trim().length > 0);

  if (!llmsTxt || llmsTxt.trim().length === 0) {
    fixes.push({
      priority: 'high',
      category: 'llms_txt',
      target: 'llms.txt',
      issue: 'llms.txt file is missing or empty.',
      recommendation:
        'Create /llms.txt with an H1 title (`# Site Name`), a `> summary` blockquote, and Markdown links `[Title](url)` to key documentation, pricing, and product pages.',
    });

    return {
      present: false,
      fullPresent,
      score: fullPresent ? 25 : 0,
      title: null,
      hasH1: false,
      summary: null,
      hasBlockquoteSummary: false,
      links: [],
      brokenLinks: [],
      fixes,
    };
  }

  const lines = llmsTxt.split(/\r?\n/, MAX_LLMS_LINES);
  let title: string | null = null;
  const summaryLines: string[] = [];
  let currentSection: string | null = null;
  const links: LlmsTxtLink[] = [];

  for (const rawLine of lines) {
    const bounded = rawLine.length > MAX_LINE_LENGTH ? rawLine.slice(0, MAX_LINE_LENGTH) : rawLine;
    const line = bounded.trim();
    if (!line) continue;

    if (!title && /^#\s+(.+)$/.test(line)) {
      const match = /^#\s+(.+)$/.exec(line);
      if (match?.[1]) {
        title = match[1].trim();
      }
      continue;
    }

    if (/^##\s+(.+)$/.test(line)) {
      const match = /^##\s+(.+)$/.exec(line);
      if (match?.[1]) {
        currentSection = match[1].trim();
      }
      continue;
    }

    if (line.startsWith('>')) {
      const text = line.replace(/^>\s?/, '').trim();
      if (text) summaryLines.push(text);
      continue;
    }

    MARKDOWN_LINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKDOWN_LINK_RE.exec(line)) !== null) {
      const linkTitle = match[1]?.trim() ?? '';
      const url = match[2]?.trim() ?? '';
      if (!url) continue;
      const isRelative = !isRemoteUrl(url) && !url.startsWith('mailto:') && !url.startsWith('#');
      links.push({
        title: linkTitle,
        url,
        section: currentSection,
        isRelative,
      });
    }
  }

  const hasH1 = Boolean(title);
  const summary = summaryLines.length > 0 ? summaryLines.join(' ') : null;
  const hasBlockquoteSummary = Boolean(summary);

  // Verify local relative file targets in offline directory mode with realpath symlink containment
  if (options.baseDir) {
    const resolvedBase = path.resolve(options.baseDir);
    let resolvedBaseReal = resolvedBase;
    try {
      resolvedBaseReal = fs.realpathSync(resolvedBase);
    } catch {
      resolvedBaseReal = resolvedBase;
    }

    for (const link of links) {
      if (!link.isRelative) continue;
      const cleanPath = stripQueryAndHash(link.url);
      if (!cleanPath) continue;
      const normalizedRel = cleanPath.startsWith('/') ? cleanPath.slice(1) : cleanPath;
      const candidate = path.resolve(resolvedBase, normalizedRel);
      const withinBase =
        candidate === resolvedBase || candidate.startsWith(resolvedBase + path.sep);
      if (!withinBase) {
        link.targetExists = false;
        continue;
      }
      const publicCandidate = path.resolve(resolvedBase, 'public', normalizedRel);
      const publicWithinBase =
        publicCandidate === resolvedBase || publicCandidate.startsWith(resolvedBase + path.sep);
      link.targetExists =
        existsWithinRealBase(candidate, resolvedBaseReal) ||
        existsWithinRealBase(path.join(candidate, 'index.html'), resolvedBaseReal) ||
        (publicWithinBase && existsWithinRealBase(publicCandidate, resolvedBaseReal));
    }
  }

  // Optional HTTP link check ONLY when explicitly requested in URL mode with SSRF + manual redirects
  if (options.checkLinks && options.fetchFn) {
    const fetchFn = options.fetchFn;
    const timeoutMs = options.timeoutMs ?? 5000;
    const checkDns = options.checkDns ?? fetchFn === globalThis.fetch;
    const targets = links.slice(0, 15);
    await Promise.all(
      targets.map(async (link) => {
        if (link.url.startsWith('mailto:') || link.url.startsWith('#')) return;
        let resolvedUrl = link.url;
        if (link.isRelative) {
          if (!options.baseUrl) return;
          try {
            resolvedUrl = new URL(link.url, options.baseUrl).toString();
          } catch {
            link.httpStatus = 0;
            return;
          }
        }
        try {
          const res = await safeFetchLocal(resolvedUrl, {
            fetchFn,
            method: 'HEAD',
            timeoutMs,
            maxRedirects: 3,
            checkDns,
            allowPrivateNetwork: options.allowPrivateNetwork,
          });
          await res.body?.cancel().catch(() => undefined);
          if (res.status === 405) {
            const getRes = await safeFetchLocal(resolvedUrl, {
              fetchFn,
              method: 'GET',
              timeoutMs,
              maxRedirects: 3,
              checkDns,
              allowPrivateNetwork: options.allowPrivateNetwork,
            });
            await getRes.body?.cancel().catch(() => undefined);
            link.httpStatus = getRes.status;
          } else {
            link.httpStatus = res.status;
          }
        } catch {
          link.httpStatus = 0;
        }
      })
    );
  }

  const brokenLinks = links.filter(
    (l) =>
      l.targetExists === false ||
      (typeof l.httpStatus === 'number' && (l.httpStatus === 0 || l.httpStatus >= 400))
  );

  let score = 30; // base credit for having llms.txt

  if (hasH1) {
    score += 20;
  } else {
    fixes.push({
      priority: 'medium',
      category: 'llms_txt',
      target: 'llms.txt',
      issue: 'llms.txt is missing an H1 title (`# Title`).',
      recommendation:
        'Add a top-level `# Brand or Product Name` heading as the first line of llms.txt.',
    });
  }

  if (hasBlockquoteSummary) {
    score += 20;
  } else {
    fixes.push({
      priority: 'medium',
      category: 'llms_txt',
      target: 'llms.txt',
      issue: 'llms.txt is missing a `>` blockquote summary.',
      recommendation:
        'Add a concise 1-2 sentence `> ...` blockquote immediately below the H1 summarizing what your site does and who it serves.',
    });
  }

  if (links.length > 0) {
    score += 20;
  } else {
    fixes.push({
      priority: 'medium',
      category: 'llms_txt',
      target: 'llms.txt',
      issue: 'llms.txt contains no Markdown links `[Title](url)`.',
      recommendation:
        'List curated Markdown links grouped under `## Section` headings so LLMs can locate canonical docs and specs.',
    });
  }

  if (fullPresent) {
    score += 10;
  } else {
    fixes.push({
      priority: 'low',
      category: 'llms_txt',
      target: 'llms-full.txt',
      issue: 'llms-full.txt is not present.',
      recommendation:
        'Optionally publish /llms-full.txt with expanded inline documentation for deep context ingestion.',
    });
  }

  if (brokenLinks.length > 0) {
    score -= Math.min(30, brokenLinks.length * 10);
    fixes.push({
      priority: 'high',
      category: 'llms_txt',
      target: 'llms.txt',
      issue: `${brokenLinks.length} broken link(s) detected in llms.txt: ${brokenLinks.map((b) => b.url).join(', ')}.`,
      recommendation: 'Fix or remove dead paths in llms.txt so AI agents only follow valid resources.',
    });
  }

  return {
    present: true,
    fullPresent,
    score: Math.max(0, Math.min(100, score)),
    title,
    hasH1,
    summary,
    hasBlockquoteSummary,
    links,
    brokenLinks,
    fixes,
  };
}
