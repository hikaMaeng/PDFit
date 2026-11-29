import { bookIndexTermKey, type BookIndexEntry } from '../../../common/protocol/book-index/index.js';

export const indexJumpLabels = '#abcdefghijklmnopqrstuvwxyz가나다라마바사아자차카타파하';
const hangulSections = '가가나다다라마바바사사아자자차카타파하';

function indexSection(term: string, language: string) {
  const initial = term.normalize('NFKD').match(/^\p{L}/u)?.[0];
  if (!initial) return '#';
  const hangul = hangulSections[initial.codePointAt(0)! - 0x1100];
  if (hangul) return hangul;
  return /^[a-z]$/i.test(initial) ? initial.toLowerCase() : initial.toLocaleUpperCase(language);
}

export function groupBookIndexEntries(entries: BookIndexEntry[], filter: string, language: string) {
  const collator = new Intl.Collator(language, { sensitivity: 'base', numeric: true });
  const query = bookIndexTermKey(filter);
  const results = entries.filter(({ term }) => bookIndexTermKey(term).includes(query))
    .sort((a, b) => collator.compare(a.term, b.term));

  const groups = new Map<string, BookIndexEntry[]>();
  for (const entry of results) {
    const label = indexSection(entry.term, language);
    const group = groups.get(label);
    if (group) group.push(entry);
    else groups.set(label, [entry]);
  }
  return { results, groups };
}
