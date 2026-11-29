import {
  BOOK_INDEX_MAX_ENTRIES, BOOK_INDEX_MAX_PAGES_PER_TERM, BOOK_INDEX_MAX_TERM_LENGTH,
  bookIndexTermKey, isBookIndexPage, type BookIndexEntry,
} from '../../../common/protocol/book-index/index.js';

export const INDEX_OCR_TEXT_LIMIT = 250_000;
const pageList = /^(\d+(?:-\d+)?)(?:(?:\s*[,;、]\s*|\s+)\d+(?:-\d+)?)*$/u;
const pageStart = /\d/u;
const section = /^(?:[A-Z]|[\u1100-\u1112]|[#＃])$/iu;
const indexHeading = /^(?:찾아\s*보기|색인|인덱스|INDEX|索引|さくいん|ÍNDICE)$/iu;

export function parseIndexPages(text: string): number[] | null {
  const source = text.normalize('NFKC').trim().replace(/\s*[-–—−~～]\s*/gu, '-').replace(/[.,;、]$/u, '').trimEnd();
  if (!pageList.test(source)) return null;
  const pages = new Set<number>();
  for (const token of source.split(/[\s,;、]+/u)) {
    const [rawStart, rawEnd = rawStart] = token.split('-');
    const start = Number(rawStart);
    const end = Number(rawEnd);
    if (!isBookIndexPage(start) || !isBookIndexPage(end) || end < start ||
      end - start >= BOOK_INDEX_MAX_PAGES_PER_TERM) return null;
    for (let page = start; page <= end; page++) pages.add(page);
    if (pages.size > BOOK_INDEX_MAX_PAGES_PER_TERM) return null;
  }
  return [...pages].sort((a, b) => a - b);
}

export function mergeIndexEntries(existing: BookIndexEntry[], incoming: BookIndexEntry[]) {
  const entries = new Map(existing.map((entry) => [bookIndexTermKey(entry.term), entry]));
  const review: string[] = [];
  for (const entry of incoming) {
    const key = bookIndexTermKey(entry.term);
    const previous = entries.get(key);
    const pages = [...new Set([...(previous?.pages ?? []), ...entry.pages])].sort((a, b) => a - b);
    if ((!previous && entries.size >= BOOK_INDEX_MAX_ENTRIES) || pages.length > BOOK_INDEX_MAX_PAGES_PER_TERM) {
      review.push(`${entry.term}  ${entry.pages.join(', ')}`);
      continue;
    }
    entries.set(key, { term: previous?.term ?? entry.term, pages });
  }
  return { entries: [...entries.values()], review };
}

export function parseOcrIndex(text: string) {
  const candidates: BookIndexEntry[] = [];
  const review: string[] = [];
  let pendingTerm: string | null = null;
  let continued = false;
  const lines = text.normalize('NFKC').split(/\r?\n/u).flatMap((line) => line.split(/(?<=[\d,])(?:\t+| {3,})(?=[\p{L}])/u));
  for (const line of lines) {
    const raw = line.trim();
    if (!raw) continue;
    const heading = raw.replace(/^[\d\s/\\|·]+|[\d\s/\\|·]+$/gu, '');
    if (section.test(raw) || indexHeading.test(heading)) {
      if (pendingTerm) review.push(pendingTerm);
      pendingTerm = null;
      continued = false;
      continue;
    }

    const onlyPages = parseIndexPages(raw);
    if (onlyPages) {
      const previous = candidates.at(-1);
      if (pendingTerm) candidates.push({ term: pendingTerm, pages: onlyPages });
      else if (continued && previous) candidates.push({ term: previous.term, pages: onlyPages });
      else review.push(raw);
      pendingTerm = null;
      continued = /[,;、]$/u.test(raw);
      continue;
    }

    const columns = raw.match(/(?:\s{2,}|\s*[.…·•:]{2,}\s*|\s*:\s*)(?=\d)/u);
    const gaps = columns ? [columns] : raw.matchAll(/\s+(?=\d)/gu);
    let entry: BookIndexEntry | undefined;
    for (const gap of gaps) {
      const split = gap.index ?? 0;
      if (split > BOOK_INDEX_MAX_TERM_LENGTH) break;
      const term = raw.slice(0, split).trim().replace(/\s+/gu, ' ');
      const pages = parseIndexPages(raw.slice(split + gap[0].length));
      if (term && /[\p{L}\p{N}]/u.test(term) && pages) {
        entry = { term, pages };
        break;
      }
    }
    if (entry) {
      if (pendingTerm) review.push(pendingTerm);
      candidates.push(entry);
      pendingTerm = null;
      continued = /[,;、]$/u.test(raw);
      continue;
    }

    if (pendingTerm) review.push(pendingTerm);
    pendingTerm = !pageStart.test(raw) && raw.length <= BOOK_INDEX_MAX_TERM_LENGTH && /\p{L}/u.test(raw)
      ? raw.replace(/\s+/gu, ' ') : null;
    if (!pendingTerm) review.push(raw);
    continued = false;
  }
  if (pendingTerm) review.push(pendingTerm);
  const merged = mergeIndexEntries([], candidates);
  return { entries: merged.entries, review: [...review, ...merged.review] };
}
