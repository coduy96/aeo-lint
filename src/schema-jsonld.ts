import * as cheerio from 'cheerio';
import type { AeoFix, HeadingNode, JsonLdItem, SchemaAnalysis } from './types.js';

const REQUIRED_FIELDS_BY_TYPE: Record<string, string[]> = {
  SoftwareApplication: ['name', 'applicationCategory', 'operatingSystem', 'offers'],
  Product: ['name', 'description', 'offers'],
  Organization: ['name', 'url'],
  FAQPage: ['mainEntity'],
};

const DEPRECATED_TYPES = new Set(['HowTo']);

function isRelativeUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return false;
  if (trimmed.startsWith('data:') || trimmed.startsWith('mailto:') || trimmed.startsWith('#')) {
    return false;
  }
  return true;
}

function collectRelativeUrlFields(obj: Record<string, unknown>): string[] {
  const fields: string[] = [];
  const keysToCheck = ['url', 'image', 'logo'];

  for (const key of keysToCheck) {
    const val = obj[key];
    if (typeof val === 'string') {
      if (isRelativeUrl(val)) fields.push(key);
    } else if (Array.isArray(val)) {
      const hasRel = val.some((entry) => {
        if (typeof entry === 'string') return isRelativeUrl(entry);
        if (entry && typeof entry === 'object' && 'url' in entry) {
          return isRelativeUrl((entry as Record<string, unknown>).url);
        }
        return false;
      });
      if (hasRel) fields.push(key);
    } else if (val && typeof val === 'object' && 'url' in val) {
      if (isRelativeUrl((val as Record<string, unknown>).url)) {
        fields.push(`${key}.url`);
      }
    }
  }

  return fields;
}

function normalizeTypes(rawType: unknown): string[] {
  if (typeof rawType === 'string' && rawType.trim()) return [rawType.trim()];
  if (Array.isArray(rawType)) {
    return rawType.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  }
  return [];
}

function hasField(obj: Record<string, unknown>, field: string): boolean {
  const val = obj[field];
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

export function analyzeSchemaAndStructure(
  htmlOrDoc: string | cheerio.CheerioAPI
): SchemaAnalysis {
  const $ = typeof htmlOrDoc === 'string' ? cheerio.load(htmlOrDoc) : htmlOrDoc;
  const fixes: AeoFix[] = [];

  const items: JsonLdItem[] = [];
  const detectedTypesSet = new Set<string>();
  let jsonLdCount = 0;
  let validJsonLdCount = 0;

  $('script[type="application/ld+json"]').each((idx, el) => {
    jsonLdCount += 1;
    const rawText = $(el).html() ?? $(el).text() ?? '';
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      items.push({
        index: idx,
        rawType: null,
        validJson: false,
        hasSchemaContext: false,
        deprecatedTypes: [],
        missingRequiredFields: [],
        relativeUrlFields: [],
      });
      fixes.push({
        priority: 'high',
        category: 'schema',
        target: `script[type="application/ld+json"]#${idx}`,
        issue: 'Invalid JSON syntax inside JSON-LD script tag.',
        recommendation: 'Fix JSON syntax errors so search engines and AI parsers can extract structured data.',
      });
      return;
    }

    validJsonLdCount += 1;

    const rootObj =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    const rootContext = rootObj?.['@context'];

    const entities: Record<string, unknown>[] = [];
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (entry && typeof entry === 'object') entities.push(entry as Record<string, unknown>);
      }
    } else if (rootObj) {
      if (Array.isArray(rootObj['@graph'])) {
        for (const node of rootObj['@graph']) {
          if (node && typeof node === 'object') entities.push(node as Record<string, unknown>);
        }
      } else {
        entities.push(rootObj);
      }
    }

    for (const entity of entities) {
      const ctxVal = entity['@context'] ?? rootContext;
      const hasSchemaContext =
        typeof ctxVal === 'string'
          ? ctxVal.toLowerCase().includes('schema.org')
          : Array.isArray(ctxVal)
            ? ctxVal.some((c) => typeof c === 'string' && c.toLowerCase().includes('schema.org'))
            : false;

      const types = normalizeTypes(entity['@type']);
      for (const t of types) detectedTypesSet.add(t);

      const deprecatedTypes = types.filter((t) => DEPRECATED_TYPES.has(t));
      const missingRequiredFields: string[] = [];

      for (const t of types) {
        const reqFields = REQUIRED_FIELDS_BY_TYPE[t];
        if (!reqFields) continue;
        for (const field of reqFields) {
          if (!hasField(entity, field) && !missingRequiredFields.includes(field)) {
            missingRequiredFields.push(field);
          }
        }
      }

      const relativeUrlFields = collectRelativeUrlFields(entity);

      items.push({
        index: idx,
        rawType: types.length === 0 ? null : types.length === 1 ? (types[0] ?? null) : types,
        validJson: true,
        hasSchemaContext,
        deprecatedTypes,
        missingRequiredFields,
        relativeUrlFields,
      });

      if (!hasSchemaContext) {
        fixes.push({
          priority: 'medium',
          category: 'schema',
          target: `jsonld:${types.join(',') || idx}`,
          issue: 'JSON-LD block is missing `@context: "https://schema.org"`.',
          recommendation: 'Set `"@context": "https://schema.org"` on the root JSON-LD object.',
        });
      }

      if (types.length === 0) {
        fixes.push({
          priority: 'medium',
          category: 'schema',
          target: `jsonld#${idx}`,
          issue: 'JSON-LD entity is missing an `@type` declaration.',
          recommendation: 'Add a valid Schema.org `@type` (e.g., Organization, SoftwareApplication, Product, FAQPage).',
        });
      }

      if (deprecatedTypes.length > 0) {
        fixes.push({
          priority: 'high',
          category: 'schema',
          target: `jsonld:${deprecatedTypes.join(',')}`,
          issue: `Deprecated Schema.org type detected: ${deprecatedTypes.join(', ')}.`,
          recommendation:
            'Replace deprecated HowTo schema with concise answer-first sections, FAQPage, or Article/Product/SoftwareApplication structured data.',
        });
      }

      if (missingRequiredFields.length > 0) {
        fixes.push({
          priority: 'medium',
          category: 'schema',
          target: `jsonld:${types.join(',')}`,
          issue: `${types.join('/')} JSON-LD is missing recommended properties: ${missingRequiredFields.join(', ')}.`,
          recommendation: `Populate ${missingRequiredFields.join(', ')} so rich snippets and AI entity extraction succeed.`,
        });
      }

      if (relativeUrlFields.length > 0) {
        fixes.push({
          priority: 'medium',
          category: 'schema',
          target: `jsonld:${types.join(',') || idx}`,
          issue: `Relative URL(s) used in JSON-LD field(s): ${relativeUrlFields.join(', ')}.`,
          recommendation: 'Use fully-qualified absolute https:// URLs for `url`, `image`, and `logo` in JSON-LD.',
        });
      }
    }
  });

  if (jsonLdCount === 0) {
    fixes.push({
      priority: 'high',
      category: 'schema',
      target: 'head',
      issue: 'No `<script type="application/ld+json">` structured data found.',
      recommendation:
        'Add Organization, SoftwareApplication/Product, and FAQPage JSON-LD with `@context: "https://schema.org"` and absolute URLs.',
    });
  }

  // Canonical check
  const canonicalRaw = $('link[rel="canonical"]').first().attr('href')?.trim() ?? null;
  const canonical = canonicalRaw && canonicalRaw.length > 0 ? canonicalRaw : null;
  if (!canonical) {
    fixes.push({
      priority: 'medium',
      category: 'technical',
      target: 'link[rel="canonical"]',
      issue: 'Missing `<link rel="canonical">` tag.',
      recommendation: 'Add a self-referencing absolute `<link rel="canonical" href="https://...">` in `<head>`.',
    });
  } else if (isRelativeUrl(canonical)) {
    fixes.push({
      priority: 'low',
      category: 'technical',
      target: 'link[rel="canonical"]',
      issue: `Canonical URL is relative (${canonical}).`,
      recommendation: 'Use an absolute https:// URL in `<link rel="canonical">`.',
    });
  }

  // Hreflang check
  const hreflang: Array<{ lang: string; href: string }> = [];
  $('link[rel="alternate"][hreflang]').each((_, el) => {
    const lang = $(el).attr('hreflang')?.trim();
    const href = $(el).attr('href')?.trim();
    if (lang && href) {
      hreflang.push({ lang, href });
    }
  });

  // Heading outline (h1-h3)
  const headings: HeadingNode[] = [];
  $('h1, h2, h3').each((_, el) => {
    const tag = el.tagName?.toLowerCase();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (tag === 'h1') headings.push({ level: 1, text });
    else if (tag === 'h2') headings.push({ level: 2, text });
    else if (tag === 'h3') headings.push({ level: 3, text });
  });

  const h1Count = headings.filter((h) => h.level === 1).length;
  if (h1Count === 0) {
    fixes.push({
      priority: 'high',
      category: 'technical',
      target: 'h1',
      issue: 'Page has no `<h1>` heading.',
      recommendation: 'Add a single descriptive `<h1>` heading at the top of the page.',
    });
  } else if (h1Count > 1) {
    fixes.push({
      priority: 'low',
      category: 'technical',
      target: 'h1',
      issue: `Page has ${h1Count} \`<h1>\` headings; expected 1.`,
      recommendation: 'Use a single primary `<h1>` and demote secondary headings to `<h2>`/`<h3>`.',
    });
  }

  let hasHeadingHierarchyGaps = false;
  for (let i = 1; i < headings.length; i += 1) {
    const prev = headings[i - 1];
    const curr = headings[i];
    if (prev && curr && curr.level - prev.level > 1) {
      hasHeadingHierarchyGaps = true;
      break;
    }
  }
  if (hasHeadingHierarchyGaps) {
    fixes.push({
      priority: 'low',
      category: 'technical',
      target: 'headings',
      issue: 'Heading hierarchy skips levels (e.g., `<h1>` directly followed by `<h3>`).',
      recommendation: 'Nest headings sequentially (`<h1>` -> `<h2>` -> `<h3>`) for clean AI document outlining.',
    });
  }

  // Score calculation (0..100)
  let score = 100;
  if (jsonLdCount === 0) {
    score -= 45;
  } else {
    const invalidCount = items.filter((i) => !i.validJson).length;
    const missingCtxCount = items.filter((i) => i.validJson && !i.hasSchemaContext).length;
    const deprecatedCount = items.filter((i) => i.deprecatedTypes.length > 0).length;
    const missingFieldsCount = items.filter((i) => i.missingRequiredFields.length > 0).length;
    const relativeUrlCount = items.filter((i) => i.relativeUrlFields.length > 0).length;

    score -= Math.min(30, invalidCount * 20);
    score -= Math.min(15, missingCtxCount * 10);
    score -= Math.min(20, deprecatedCount * 15);
    score -= Math.min(20, missingFieldsCount * 10);
    score -= Math.min(10, relativeUrlCount * 5);
  }

  if (!canonical) score -= 10;
  else if (isRelativeUrl(canonical)) score -= 5;

  if (h1Count === 0) score -= 15;
  else if (h1Count > 1) score -= 5;

  if (hasHeadingHierarchyGaps) score -= 5;

  return {
    score: Math.max(0, Math.min(100, score)),
    jsonLdCount,
    validJsonLdCount,
    detectedTypes: Array.from(detectedTypesSet),
    items,
    canonical,
    hreflang,
    headings,
    h1Count,
    hasHeadingHierarchyGaps,
    fixes,
  };
}
