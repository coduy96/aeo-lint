import type { AeoFix, BotAccessStatus, BotCategory, BotRuleStatus, RobotsAnalysis } from './types.js';

export const AI_TRAINING_BOTS = [
  'GPTBot',
  'ClaudeBot',
  'Google-Extended',
  'CCBot',
  'Bytespider',
] as const;

export const AI_SEARCH_BOTS = [
  'OAI-SearchBot',
  'ChatGPT-User',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Googlebot',
  'GrokBot',
] as const;

interface RuleGroup {
  userAgents: string[];
  allow: string[];
  disallow: string[];
}

function parseRobotsGroups(content: string): { groups: RuleGroup[]; sitemaps: string[] } {
  const lines = content.split(/\r?\n/);
  const groups: RuleGroup[] = [];
  const sitemaps: string[] = [];

  let currentGroup: RuleGroup | null = null;
  let seenDirectiveInGroup = false;

  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf('#');
    const cleaned = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!cleaned) continue;

    const colonIdx = cleaned.indexOf(':');
    if (colonIdx <= 0) continue;

    const key = cleaned.slice(0, colonIdx).trim().toLowerCase();
    const value = cleaned.slice(colonIdx + 1).trim();

    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }

    if (key === 'user-agent') {
      if (!currentGroup || seenDirectiveInGroup) {
        currentGroup = { userAgents: [], allow: [], disallow: [] };
        groups.push(currentGroup);
        seenDirectiveInGroup = false;
      }
      if (value) {
        currentGroup.userAgents.push(value.toLowerCase());
      }
      continue;
    }

    if (!currentGroup) continue;

    if (key === 'disallow') {
      seenDirectiveInGroup = true;
      currentGroup.disallow.push(value);
    } else if (key === 'allow') {
      seenDirectiveInGroup = true;
      currentGroup.allow.push(value);
    }
  }

  return { groups, sitemaps };
}

function isRootBlocked(allow: string[], disallow: string[]): boolean {
  // RFC 9309 longest-match rule for root path "/"
  // Empty Disallow: means allow all.
  let longestAllow = -1;
  let longestDisallow = -1;

  for (const rule of allow) {
    if (rule === '/' || rule === '/*' || rule === '') {
      // Allow: "" has no effect; Allow: / has length 1
      if (rule.length > 0) {
        longestAllow = Math.max(longestAllow, rule.length);
      }
    }
  }

  for (const rule of disallow) {
    if (rule === '') {
      // Empty Disallow explicitly allows all paths unless another Disallow exists
      continue;
    }
    if (rule === '/' || rule === '/*') {
      longestDisallow = Math.max(longestDisallow, rule.length);
    }
  }

  if (longestDisallow < 0) return false;
  // On tie, Allow takes precedence per RFC 9309
  return longestDisallow > longestAllow;
}

function evaluateBot(
  bot: string,
  category: BotCategory,
  groups: RuleGroup[]
): BotRuleStatus {
  const botLower = bot.toLowerCase();

  // Exact match takes precedence over wildcard "*"
  const exactGroups = groups.filter((g) => g.userAgents.includes(botLower));
  const wildcardGroups = groups.filter((g) => g.userAgents.includes('*'));

  const matchedGroups = exactGroups.length > 0 ? exactGroups : wildcardGroups;
  if (matchedGroups.length === 0) {
    return {
      bot,
      category,
      status: 'unspecified',
      matchedUserAgent: null,
      disallowedPaths: [],
      allowedPaths: [],
    };
  }

  const matchedUserAgent = exactGroups.length > 0 ? bot : '*';
  const allowedPaths = matchedGroups.flatMap((g) => g.allow).filter((p) => p !== '');
  const disallowedPaths = matchedGroups.flatMap((g) => g.disallow).filter((p) => p !== '');

  const hasExplicitEmptyDisallow = matchedGroups.some((g) => g.disallow.includes(''));
  const blocked = isRootBlocked(allowedPaths, disallowedPaths);

  let status: BotAccessStatus = 'unspecified';
  if (blocked) {
    status = 'blocked';
  } else if (
    exactGroups.length > 0 &&
    (allowedPaths.includes('/') || hasExplicitEmptyDisallow || disallowedPaths.length === 0)
  ) {
    status = 'allowed';
  } else if (wildcardGroups.length > 0 && !blocked) {
    status = 'allowed';
  }

  return {
    bot,
    category,
    status,
    matchedUserAgent,
    disallowedPaths,
    allowedPaths,
  };
}

export function analyzeRobotsTxt(robotsTxt: string | null | undefined): RobotsAnalysis {
  const fixes: AeoFix[] = [];

  if (!robotsTxt || robotsTxt.trim().length === 0) {
    const trainingBots: BotRuleStatus[] = AI_TRAINING_BOTS.map((bot) => ({
      bot,
      category: 'training',
      status: 'unspecified',
      matchedUserAgent: null,
      disallowedPaths: [],
      allowedPaths: [],
    }));
    const searchBots: BotRuleStatus[] = AI_SEARCH_BOTS.map((bot) => ({
      bot,
      category: 'search',
      status: 'unspecified',
      matchedUserAgent: null,
      disallowedPaths: [],
      allowedPaths: [],
    }));

    fixes.push({
      priority: 'medium',
      category: 'robots',
      target: 'robots.txt',
      issue: 'robots.txt is missing or empty.',
      recommendation:
        'Publish a robots.txt that explicitly allows AI search/retrieval bots (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Googlebot, GrokBot) and lists your Sitemap URL.',
    });

    return {
      present: false,
      score: 65,
      trainingBots,
      searchBots,
      blockedSearchBots: [],
      blockedTrainingBots: [],
      sitemaps: [],
      fixes,
    };
  }

  const { groups, sitemaps } = parseRobotsGroups(robotsTxt);

  const trainingBots = AI_TRAINING_BOTS.map((bot) => evaluateBot(bot, 'training', groups));
  const searchBots = AI_SEARCH_BOTS.map((bot) => evaluateBot(bot, 'search', groups));

  const blockedSearchBots = searchBots
    .filter((b) => b.status === 'blocked')
    .map((b) => b.bot);
  const blockedTrainingBots = trainingBots
    .filter((b) => b.status === 'blocked')
    .map((b) => b.bot);

  let score = 100;

  if (blockedSearchBots.length > 0) {
    score -= Math.min(80, blockedSearchBots.length * 20);
    fixes.push({
      priority: 'high',
      category: 'robots',
      target: 'robots.txt',
      issue: `Accidental block detected on AI search/retrieval bots: ${blockedSearchBots.join(', ')}.`,
      recommendation:
        'Allow AI retrieval/search crawlers (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User, Googlebot, GrokBot) so live AI answers can cite your pages. Only block training bots (GPTBot, ClaudeBot, Google-Extended, CCBot, Bytespider) if you want to opt out of model training.',
    });
  }

  if (sitemaps.length === 0) {
    score -= 10;
    fixes.push({
      priority: 'low',
      category: 'robots',
      target: 'robots.txt',
      issue: 'No Sitemap directive found in robots.txt.',
      recommendation: 'Add a `Sitemap: https://yourdomain.com/sitemap.xml` line to robots.txt.',
    });
  }

  const wildcardGroup = groups.find((g) => g.userAgents.includes('*'));
  if (!wildcardGroup) {
    score -= 5;
    fixes.push({
      priority: 'low',
      category: 'robots',
      target: 'robots.txt',
      issue: 'No default `User-agent: *` group defined in robots.txt.',
      recommendation: 'Include a `User-agent: *` fallback rule with `Allow: /` or specific path controls.',
    });
  }

  return {
    present: true,
    score: Math.max(0, Math.min(100, score)),
    trainingBots,
    searchBots,
    blockedSearchBots,
    blockedTrainingBots,
    sitemaps,
    fixes,
  };
}
