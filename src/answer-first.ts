import * as cheerio from 'cheerio';
import type { AeoFix, AnswerFirstAnalysis, AnswerFirstSection } from './types.js';

const MAX_DIRECT_ANSWER_WORDS = 60;

function countWords(text: string): number {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return 0;
  return normalized.split(' ').length;
}

function findFirstParagraphAfterHeading(
  $: cheerio.CheerioAPI,
  headingEl: ReturnType<cheerio.CheerioAPI>
): string {
  // Walk following siblings; if none, walk parent's next siblings up to one container level
  let next = headingEl.next();
  let steps = 0;

  while (next.length > 0 && steps < 8) {
    steps += 1;
    const tag = next.prop('tagName')?.toLowerCase() ?? '';
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      return '';
    }
    if (tag === 'p') {
      const txt = next.text().replace(/\s+/g, ' ').trim();
      if (txt.length > 0) return txt;
    } else {
      const nestedP = next.find('p').first();
      if (nestedP.length > 0) {
        const txt = nestedP.text().replace(/\s+/g, ' ').trim();
        if (txt.length > 0) return txt;
      }
    }
    next = next.next();
  }

  return '';
}

export function analyzeAnswerFirst(
  htmlOrDoc: string | cheerio.CheerioAPI,
  targetQuery?: string
): AnswerFirstAnalysis {
  const $ = typeof htmlOrDoc === 'string' ? cheerio.load(htmlOrDoc) : htmlOrDoc;
  const fixes: AeoFix[] = [];
  const sections: AnswerFirstSection[] = [];

  const root = $('main').length > 0 ? $('main').first() : $('article').length > 0 ? $('article').first() : $('body');
  const headingEls = root.find('h1, h2, h3');

  headingEls.each((_, el) => {
    const $heading = $(el);
    const headingText = $heading.text().replace(/\s+/g, ' ').trim();
    if (!headingText) return;

    const tag = el.tagName?.toLowerCase() ?? 'h2';
    const level = tag === 'h1' ? 1 : tag === 'h3' ? 3 : 2;
    const firstParagraph = findFirstParagraphAfterHeading($, $heading);
    const wordCount = countWords(firstParagraph);

    if (wordCount === 0) {
      // Heading has no immediate paragraph (could be structural/nav wrapper), record only for h2/h3 content headings if needed
      return;
    }

    const isDirectAnswer = wordCount <= MAX_DIRECT_ANSWER_WORDS;
    const excerpt =
      firstParagraph.length > 140 ? `${firstParagraph.slice(0, 137)}...` : firstParagraph;

    sections.push({
      heading: headingText,
      level,
      firstParagraphWordCount: wordCount,
      isDirectAnswer,
      excerpt,
    });
  });

  const totalSections = sections.length;
  const directAnswerSections = sections.filter((s) => s.isDirectAnswer).length;
  const totalWords = sections.reduce((sum, s) => sum + s.firstParagraphWordCount, 0);
  const averageFirstParagraphWords =
    totalSections > 0 ? Math.round(totalWords / totalSections) : 0;

  let queryMatched: boolean | null = null;
  if (targetQuery && targetQuery.trim().length > 0) {
    const terms = targetQuery
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    const corpus = sections
      .map((s) => `${s.heading} ${s.excerpt}`)
      .join(' ')
      .toLowerCase();
    queryMatched =
      terms.length === 0 ? true : terms.every((term) => corpus.includes(term));

    if (!queryMatched) {
      fixes.push({
        priority: 'medium',
        category: 'content',
        target: 'target_query',
        issue: `Opening headings and first paragraphs do not directly cover target query "${targetQuery}".`,
        recommendation: `Add a dedicated H2 matching "${targetQuery}" followed by a direct <= 60-word answer paragraph.`,
      });
    }
  }

  let score = 0;
  if (totalSections === 0) {
    score = 30;
    fixes.push({
      priority: 'medium',
      category: 'answer_first',
      target: 'content',
      issue: 'No heading + paragraph pairs detected for answer-first scoring.',
      recommendation:
        'Structure key sections with clear H1/H2/H3 headings immediately followed by concise (< 60 words) direct-answer `<p>` blocks.',
    });
  } else {
    score = Math.round((directAnswerSections / totalSections) * 100);
    const verboseSections = sections.filter((s) => !s.isDirectAnswer);
    if (verboseSections.length > 0) {
      fixes.push({
        priority: verboseSections.length >= 2 ? 'high' : 'medium',
        category: 'answer_first',
        target: verboseSections.map((s) => s.heading).slice(0, 3).join(', '),
        issue: `${verboseSections.length} section(s) open with paragraphs > ${MAX_DIRECT_ANSWER_WORDS} words (avg ${averageFirstParagraphWords} words).`,
        recommendation: `Tighten the first paragraph under each heading to <= ${MAX_DIRECT_ANSWER_WORDS} words with a direct, quotable answer before elaborating.`,
      });
    }
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    totalSections,
    directAnswerSections,
    averageFirstParagraphWords,
    queryMatched,
    sections,
    fixes,
  };
}
