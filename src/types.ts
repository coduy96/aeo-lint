export type FixPriority = 'high' | 'medium' | 'low';

export type FixCategory =
  | 'robots'
  | 'llms_txt'
  | 'schema'
  | 'technical'
  | 'answer_first'
  | 'content';

export interface AeoFix {
  priority: FixPriority;
  category: FixCategory;
  target: string;
  issue: string;
  recommendation: string;
}

export type BotCategory = 'training' | 'search';
export type BotAccessStatus = 'allowed' | 'blocked' | 'unspecified';

export interface BotRuleStatus {
  bot: string;
  category: BotCategory;
  status: BotAccessStatus;
  matchedUserAgent: string | null;
  disallowedPaths: string[];
  allowedPaths: string[];
}

export interface RobotsAnalysis {
  present: boolean;
  score: number;
  trainingBots: BotRuleStatus[];
  searchBots: BotRuleStatus[];
  blockedSearchBots: string[];
  blockedTrainingBots: string[];
  sitemaps: string[];
  fixes: AeoFix[];
}

export interface LlmsTxtLink {
  title: string;
  url: string;
  section: string | null;
  isRelative: boolean;
  targetExists?: boolean;
  httpStatus?: number;
}

export interface LlmsTxtAnalysis {
  present: boolean;
  fullPresent: boolean;
  score: number;
  title: string | null;
  hasH1: boolean;
  summary: string | null;
  hasBlockquoteSummary: boolean;
  links: LlmsTxtLink[];
  brokenLinks: LlmsTxtLink[];
  fixes: AeoFix[];
}

export interface JsonLdItem {
  index: number;
  rawType: string | string[] | null;
  validJson: boolean;
  hasSchemaContext: boolean;
  deprecatedTypes: string[];
  missingRequiredFields: string[];
  relativeUrlFields: string[];
}

export interface HeadingNode {
  level: 1 | 2 | 3;
  text: string;
}

export interface SchemaAnalysis {
  score: number;
  jsonLdCount: number;
  validJsonLdCount: number;
  detectedTypes: string[];
  items: JsonLdItem[];
  canonical: string | null;
  hreflang: Array<{ lang: string; href: string }>;
  headings: HeadingNode[];
  h1Count: number;
  hasHeadingHierarchyGaps: boolean;
  fixes: AeoFix[];
}

export interface AnswerFirstSection {
  heading: string;
  level: number;
  firstParagraphWordCount: number;
  isDirectAnswer: boolean;
  excerpt: string;
}

export interface AnswerFirstAnalysis {
  score: number;
  totalSections: number;
  directAnswerSections: number;
  averageFirstParagraphWords: number;
  queryMatched: boolean | null;
  sections: AnswerFirstSection[];
  fixes: AeoFix[];
}

export interface AeoAssets {
  url?: string;
  baseDir?: string;
  html?: string;
  robotsTxt?: string | null;
  llmsTxt?: string | null;
  llmsFullTxt?: string | null;
}

export interface AuditOptions {
  targetQuery?: string;
  checkLinks?: boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
}

export interface AeoAuditResult {
  source: 'directory' | 'html' | 'url';
  target: string;
  target_query: string | null;
  aeo_score: number;
  breakdown: {
    robots_score: number;
    llms_txt_score: number;
    schema_score: number;
    answer_first_score: number;
  };
  robots: RobotsAnalysis;
  llms_txt: LlmsTxtAnalysis;
  schema: SchemaAnalysis;
  answer_first: AnswerFirstAnalysis;
  fixes: AeoFix[];
  upgrade_prompt: string;
}
