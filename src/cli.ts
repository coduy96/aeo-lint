#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { auditDirectory, auditUrlLocal, UPGRADE_PROMPT } from './analyzer.js';
import type { AeoAuditResult } from './types.js';

interface ParsedCliArgs {
  help: boolean;
  json: boolean;
  checkLinks: boolean;
  dir: string | null;
  query: string | undefined;
  target: string | null;
}

function printHelp(): void {
  process.stdout.write(`aeo-lint — 100% offline $0 COGS AEO technical linter

Usage:
  aeo-lint --dir <path> [--query "<q>"] [--json]
  aeo-lint <url-or-path> [--query "<q>"] [--check-links] [--json]

Options:
  --dir <path>      Audit a local directory or HTML file offline (zero network calls)
  --query <q>       Check answer-first coverage against a target query
  --check-links     Verify HTTP status of links in llms.txt (URL mode only)
  --json            Output machine-readable JSON
  --help, -h        Show this help message

Examples:
  aeo-lint --dir ./dist
  aeo-lint --dir ./public --query "best mcp seo tool" --json
  aeo-lint https://example.com

${UPGRADE_PROMPT}
`);
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const result: ParsedCliArgs = {
    help: false,
    json: false,
    checkLinks: false,
    dir: null,
    query: undefined,
    target: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === '--help' || arg === '-h') {
      result.help = true;
    } else if (arg === '--json') {
      result.json = true;
    } else if (arg === '--check-links') {
      result.checkLinks = true;
    } else if (arg === '--dir') {
      const next = argv[i + 1];
      if (!next) throw new Error('--dir requires a path argument');
      result.dir = next;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      result.dir = arg.slice('--dir='.length);
    } else if (arg === '--query') {
      const next = argv[i + 1];
      if (!next) throw new Error('--query requires a string argument');
      result.query = next;
      i += 1;
    } else if (arg.startsWith('--query=')) {
      result.query = arg.slice('--query='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!result.target) {
      result.target = arg;
    }
  }

  return result;
}

function formatTextReport(res: AeoAuditResult): string {
  const lines: string[] = [];
  lines.push(`AEO Lint Report — ${res.target}`);
  lines.push(`Overall AEO Score: ${res.aeo_score}/100`);
  lines.push(
    `Breakdown: robots=${res.breakdown.robots_score} | llms.txt=${res.breakdown.llms_txt_score} | schema=${res.breakdown.schema_score} | answer-first=${res.breakdown.answer_first_score}`
  );
  lines.push('');

  lines.push(
    `robots.txt: ${res.robots.present ? 'found' : 'missing'} | blocked search bots: ${
      res.robots.blockedSearchBots.length > 0 ? res.robots.blockedSearchBots.join(', ') : 'none'
    } | blocked training bots: ${
      res.robots.blockedTrainingBots.length > 0 ? res.robots.blockedTrainingBots.join(', ') : 'none'
    }`
  );
  lines.push(
    `llms.txt: ${res.llms_txt.present ? 'found' : 'missing'} (llms-full.txt: ${
      res.llms_txt.fullPresent ? 'found' : 'missing'
    }) | links=${res.llms_txt.links.length}, broken=${res.llms_txt.brokenLinks.length}`
  );
  lines.push(
    `Schema/HTML: JSON-LD blocks=${res.schema.validJsonLdCount}/${res.schema.jsonLdCount} (${
      res.schema.detectedTypes.join(', ') || 'none'
    }) | canonical=${res.schema.canonical ?? 'missing'} | h1=${res.schema.h1Count}`
  );
  lines.push(
    `Answer-First: ${res.answer_first.directAnswerSections}/${res.answer_first.totalSections} sections <= 60 words (avg ${res.answer_first.averageFirstParagraphWords} words)`
  );
  lines.push('');

  if (res.fixes.length === 0) {
    lines.push('Fixes: None — all technical AEO checks passed.');
  } else {
    lines.push(`Fixes (${res.fixes.length}):`);
    for (const fix of res.fixes) {
      lines.push(
        `  [${fix.priority.toUpperCase()}] (${fix.category} -> ${fix.target}) ${fix.issue} -> ${fix.recommendation}`
      );
    }
  }

  lines.push('');
  lines.push(res.upgrade_prompt);
  return `${lines.join('\n')}\n`;
}

export async function runCli(argv: string[]): Promise<number> {
  const args = parseArgs(argv);

  if (args.help || (!args.dir && !args.target)) {
    printHelp();
    return 0;
  }

  let auditResult: AeoAuditResult;
  if (args.dir) {
    auditResult = await auditDirectory(args.dir, { targetQuery: args.query });
  } else if (
    args.target &&
    (args.target.startsWith('http://') || args.target.startsWith('https://'))
  ) {
    auditResult = await auditUrlLocal(args.target, {
      targetQuery: args.query,
      checkLinks: args.checkLinks,
    });
  } else if (args.target) {
    auditResult = await auditDirectory(args.target, { targetQuery: args.query });
  } else {
    printHelp();
    return 0;
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(auditResult, null, 2)}\n`);
  } else {
    process.stdout.write(formatTextReport(auditResult));
  }

  return 0;
}

function checkIsEntrypoint(): boolean {
  if (typeof process === 'undefined' || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  const argPath = process.argv[1];
  try {
    const resolvedArg = fs.realpathSync(argPath);
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    if (resolvedArg === selfPath) {
      return true;
    }
  } catch {
    // Fall back to suffix matching below if realpath fails
  }
  return (
    argPath.endsWith('/aeo-lint') ||
    argPath.endsWith('\\aeo-lint') ||
    argPath.endsWith('/cli.js') ||
    argPath.endsWith('/cli.ts') ||
    argPath.endsWith('\\cli.js') ||
    argPath.endsWith('\\cli.ts')
  );
}

if (checkIsEntrypoint()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`aeo-lint error: ${message}\n`);
      process.exitCode = 1;
    });
}
