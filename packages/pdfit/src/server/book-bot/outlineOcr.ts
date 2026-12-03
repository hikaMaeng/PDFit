import { BOOK_OUTLINE_MAX_ENTRIES, BOOK_OUTLINE_MAX_TITLE_LENGTH, type BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import { outlineTextEntries, parseOutlineText } from '../../common/outlines/bookstoreOutline.js';
import type { BookBotStore } from './types.js';

const compact = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const HEADING_NUMBER = /^(?:chapter\s+)?(\d{1,3}(?:\.\d{1,3})*)(?:[.:]\s*|\s+|$)(.*)$/i;
const CONTENTS_TITLE = /^(?:목\s*차|차\s*례|(?:table of )?contents)$/i;
const CONTENTS_LEADER = /[.·…]{2,}\s*\d{1,5}$/u;
const CHAPTER_HEADING = /^(?:chapter\s+(\d{1,3})\b|제?\s*(\d{1,3})\s*장(?=\s|[.:]|$))\s*[.:]?\s*(.*)$/i;
const SECTION_HEADING = /^(\d{1,3}(?:\.\d{1,3})+)\.?\s+(.+)$/;

// See docs/book-bot.md#editing-from-chat.
export async function buildOutlineFromSavedOcr(book: BookBotBook, title: string, total: number, store: BookBotStore) {
  const body: BookOutlineEntry[] = [];
  const seen = new Set<string>();
  const frontMatterLimit = Math.min(32, Math.max(4, Math.ceil(total / 4)));
  const contents: string[] = [];
  let contentsPage = 0;
  let chapter: string | undefined;
  let scanned = 0;
  for (let first = 1; first <= total; first += 32) {
    const pages = await store.pages(book, [{ first, last: Math.min(total, first + 31) }]);
    for (const { page, text } of pages) {
      scanned++;
      const lines = text.normalize('NFKC').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const marker = page <= frontMatterLimit ? lines.slice(0, 5).findIndex(line => CONTENTS_TITLE.test(line)) : -1;
      const continuation = contentsPage === page - 1 && contentsPage > 0;
      if (marker !== -1 || continuation || lines.filter(line => CONTENTS_LEADER.test(line)).length >= 3) {
        const rows = lines.slice(marker + 1).filter(line => /\p{L}/u.test(line));
        const parsed = parseOutlineText(rows.join('\n'), title);
        const printed = parsed.filter(row => row.printed !== null);
        if (marker !== -1 || (continuation && printed.length >= 2 && printed.length >= parsed.length / 2)) {
          contents.push(...printed.map(row => `${row.title} ... ${row.printed}`));
          contentsPage = page;
          continue;
        }
        if (lines.filter(line => CONTENTS_LEADER.test(line)).length >= 3) continue;
      }
      for (const [index, line] of lines.entries()) {
        const heading = CHAPTER_HEADING.exec(line);
        const section = SECTION_HEADING.exec(line);
        if (!heading && !section || CONTENTS_LEADER.test(line)) continue;
        const number = heading ? heading[1] ?? heading[2] : section![1];
        const headingTitle = heading ? heading[3] || lines[index + 1] : section![2];
        if (!headingTitle || headingTitle.length > 170 || !/\p{L}/u.test(headingTitle) || /[.!?。！？]$/.test(headingTitle) ||
          CHAPTER_HEADING.test(headingTitle) || SECTION_HEADING.test(headingTitle)) continue;
        const [root, ...levels] = number.split('.');
        if (!heading && chapter !== undefined && root !== chapter) continue;
        if (heading) chapter = root;
        const display = heading && !heading[3] ? `${line} ${headingTitle}` : line;
        const signature = `${number}:${compact(headingTitle)}`;
        if (seen.has(signature) || body.length >= BOOK_OUTLINE_MAX_ENTRIES) continue;
        seen.add(signature);
        const depth = Math.min(31, Math.max(0, levels.length - (chapter === undefined ? 1 : 0)));
        body.push({ key: String(body.length), title: display, depth: Math.min(depth, (body.at(-1)?.depth ?? -1) + 1), page });
      }
    }
  }
  if (contents.length >= 2) {
    const rows = outlineTextEntries(parseOutlineText(contents.join('\n'), title));
    const matched = await matchSavedOutline(book, rows, total, store);
    if (matched.matched >= Math.max(2, body.length)) return { entries: matched.entries, scanned, source: 'printed_contents' as const };
  }
  return { entries: body, scanned, source: 'body_headings' as const };
}

export async function numberOutlineTitlesFromOcr(book: BookBotBook, outline: BookOutlineEntry[], total: number, store: BookBotStore,
  { firstRow, endRow }: { firstRow: number; endRow: number }) {
  const keys = outline.map(({ title }) => HEADING_NUMBER.test(title.normalize('NFKC').trim()) ? '' : compact(title));
  const occurrences = new Map<string, number>();
  for (const key of keys) if (key) occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
  const headings = new Map<string, Map<string, Set<number>>>();
  let scanned = 0;
  for (let first = 1; first <= total; first += 32) {
    const pages = await store.pages(book, [{ first, last: Math.min(total, first + 31) }]);
    for (const { page, text } of pages) {
      scanned++;
      const lines = text.normalize('NFKC').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      for (const [index, line] of lines.entries()) {
        const heading = HEADING_NUMBER.exec(line);
        if (!heading) continue;
        const [, number, tail] = heading;
        const title = tail.replace(/(?:[.·…]{3,}| {2,})\s*\d{1,5}$/, '').trim();
        const next = lines[index + 1];
        const candidates = [title];
        if (next && (title || number.includes('.') || /^chapter\s|^\d+\.$/i.test(line)) &&
          !HEADING_NUMBER.test(next)) candidates.push(`${title} ${next}`);
        for (const candidate of candidates) {
          const key = compact(candidate);
          if (!occurrences.has(key)) continue;
          const numbers = headings.get(key) ?? new Map<string, Set<number>>();
          const pages = numbers.get(number) ?? new Set<number>();
          pages.add(page);
          numbers.set(number, pages);
          headings.set(key, numbers);
        }
      }
    }
  }
  let matched = 0;
  const entries = outline.map((entry, index) => {
    if (index < firstRow || index >= endRow) return entry;
    const key = keys[index];
    const candidates = [...(headings.get(key) ?? [])];
    const local = candidates.filter(([, pages]) => entry.page !== null && pages.has(entry.page));
    const matches = local.length || occurrences.get(key) !== 1 ? local : candidates;
    if (matches.length !== 1) return entry;
    const [number] = matches[0];
    const title = `${number}${number.includes('.') ? '' : '.'} ${entry.title}`;
    if (title.length > BOOK_OUTLINE_MAX_TITLE_LENGTH) return entry;
    matched++;
    return { ...entry, title };
  });
  return { entries, scanned, matched, eligible: keys.slice(firstRow, endRow).filter(Boolean).length };
}

// Match whole lines (including wrapped headings), never substrings from a paragraph.
export async function matchSavedOutline(book: BookBotBook, outline: BookOutlineEntry[], total: number, store: BookBotStore) {
  const keys = outline.map(({ title }) => compact(title));
  const titles = new Set(keys.filter(Boolean));
  const longestTitle = Math.max(0, ...keys.map(key => key.length));
  const headings = new Map<string, Set<number>>();
  const contents = new Map<string, Set<number>>();
  const footers = new Map<number, Set<number>>();
  let scanned = 0;
  const record = <K>(map: Map<K, Set<number>>, key: K, value: number) => {
    const values = map.get(key) ?? new Set<number>();
    values.add(value);
    map.set(key, values);
  };
  for (let first = 1; first <= total; first += 32) {
    const pages = await store.pages(book, [{ first, last: Math.min(total, first + 31) }]);
    for (const { page, text } of pages) {
      scanned++;
      const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const last = lines.at(-1) ?? '';
      const footer = /^(\d{1,5})(?:$|\s+(?:part|chapter)\s*\d)/i.exec(last)?.[1]
        ?? /^(?:part|chapter)\s*\d.*\s(\d{1,5})$/i.exec(last)?.[1];
      if (footer) record(footers, Number(footer), page);
      const direct = new Set<string>();
      const printed = new Map<string, Set<number>>();
      const fragments = lines.map(line => ({ text: compact(line), number: /(?:\s|[.…·])(\d{1,5})$/.exec(line)?.[1] }))
        .filter(fragment => fragment.text);
      for (const [end, fragment] of fragments.entries()) {
        const { number } = fragment;
        let heading = fragment.text;
        for (let start = end; start >= 0 && heading.length <= longestTitle + (number?.length ?? 0); start--) {
          if (titles.has(heading)) direct.add(heading);
          if (number) {
            const title = heading.slice(0, -number.length);
            if (titles.has(title)) record(printed, title, Number(number));
          }
          if (start) heading = fragments[start - 1].text + heading;
        }
      }
      if (printed.size >= 3) {
        for (const [title, numbers] of printed) for (const n of numbers) record(contents, title, n);
      } else {
        for (const title of direct) record(headings, title, page);
      }
    }
  }
  const candidates = keys.map(key => {
    const printed = [...(contents.get(key) ?? [])].flatMap(n => {
      const pages = footers.get(n);
      return pages?.size === 1 ? [...pages] : [];
    });
    const direct = headings.get(key) ?? new Set<number>();
    // A contents row and a unique printed footer also identify pages whose heading OCR is garbled.
    return printed.length ? [...new Set(printed)] : [...direct];
  });
  // Bound repeated titles such as chapter reviews by their neighbouring unique matches.
  let next = Number.POSITIVE_INFINITY;
  const upper = candidates.map(() => next);
  for (let i = keys.length - 1; i >= 0; i--) {
    upper[i] = next;
    if (candidates[i].length === 1) next = candidates[i][0];
  }
  let previous = 0;
  let matched = 0;
  const entries = outline.map((entry, i) => {
    const hits = candidates[i].filter(n => n >= previous && n <= upper[i]);
    if (hits.length !== 1) return entry;
    previous = hits[0];
    matched++;
    return { ...entry, page: previous };
  });
  return { entries, scanned, matched };
}
