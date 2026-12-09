import type { ComicSection } from '../../common/protocol/study-comic/index.js';
import { sectionEvidence } from './chapterEvidence.js';
import { ComicFailure, type ComicSourceContext } from './source.js';

const PAGE_TEXT_LIMIT = 100_000;
const clean = (value: string) => value.replaceAll('\0', '').trim();

// Keep both ends when a chapter or a single OCR page exceeds the provider's input budget.
function sample<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  return Array.from({ length: count }, (_, i) => items[Math.round(i * (items.length - 1) / (count - 1))]!);
}

function excerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const separator = '\n…\n';
  const width = Math.floor((limit - 2 * separator.length) / 3);
  const middle = Math.floor((chars.length - width) / 2);
  return [chars.slice(0, width), chars.slice(middle, middle + width), chars.slice(-width)]
    .map(part => part.join('').trim()).join(separator);
}

export function productionSource(section: ComicSection, context: ComicSourceContext, bookTitle?: string, bookSummary?: string,
  summaryOrigin: 'reader' | 'metadata' = 'metadata') {
  let pages = sectionEvidence(section, context.pages)
    .map(({ page, text }) => ({ page, text: clean(text) }))
    .filter(({ page, text }) => text && page >= section.first && page <= section.last);
  if (!pages.length) throw new ComicFailure('ocr');
  if (pages.reduce((sum, item) => sum + item.text.length, 0) > PAGE_TEXT_LIMIT) {
    pages = sample(pages, 250);
    const limit = Math.floor(PAGE_TEXT_LIMIT / pages.length);
    pages = pages.map(({ page, text }) => ({ page, text: excerpt(text, limit) }));
  }

  const outline = context.outline.filter(entry => clean(entry.title));
  const depth = outline.reduce((min, entry) => Math.min(min, entry.depth), Infinity);
  let chapters = outline.filter(entry => entry.depth === depth);
  if (chapters.length === 1) chapters = outline.filter(entry => entry.depth <= depth + 1);
  const structure = sample(chapters, 48).map(entry => clean(entry.title)).join(' → ');
  const path: typeof outline = [];
  for (const entry of outline) {
    while (path.length && path[path.length - 1]!.depth >= entry.depth) path.pop();
    path.push(entry);
    if (entry.page === section.first && entry.title === section.title) break;
  }
  const position = path[path.length - 1]?.title === section.title
    ? path.map(entry => entry.title).join(' → ') : section.title;
  const preface = context.preface.map(entry => [clean(entry.title),
    ...entry.pages.map(page => `PDF ${page.page}: ${clean(page.text)}`)].join('\n')).join('\n\n');
  const summary = clean(bookSummary ?? '');
  const label = summaryOrigin === 'reader' ? 'Reader-provided book summary: ' : 'Saved book summary: ';
  const overview = [clean(bookTitle ?? ''), summary
    ? label + excerpt(summary, 21_000)
    : preface ? 'Book context from the table of contents and introductory OCR.' : 'Book context from the table of contents.',
    !summary && structure && 'Book outline: ' + excerpt(structure, 6_000),
    'Selected section: ' + excerpt(position, 1_000) + ' (PDF ' + section.first + '–' + section.last + ')',
    !summary && preface && 'Introductory OCR excerpts: ' + excerpt(preface, 12_000)].filter(Boolean).join('\n');
  return { overview: excerpt(clean(overview), 24_000), pages };
}
