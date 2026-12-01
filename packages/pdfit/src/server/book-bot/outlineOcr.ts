import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import type { BookBotStore } from './types.js';

const compact = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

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
