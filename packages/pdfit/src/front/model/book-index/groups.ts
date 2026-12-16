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

// A search changes membership only. Preserve the collator order and entry references.
export function prepareBookIndexEntries(entries: BookIndexEntry[], language: string) {
  const collator = new Intl.Collator(language, { sensitivity: 'base', numeric: true });
  return entries.map(entry => ({ entry, key: bookIndexTermKey(entry.term), label: indexSection(entry.term, language) }))
    .sort((a, b) => collator.compare(a.entry.term, b.entry.term));
}

export function groupBookIndexEntries(prepared: ReturnType<typeof prepareBookIndexEntries>, filter: string) {
  const query = bookIndexTermKey(filter);
  const results: BookIndexEntry[] = [];
  const groups = new Map<string, BookIndexEntry[]>();
  for (const { entry, key, label } of prepared) {
    if (!key.includes(query)) continue;
    results.push(entry);
    const group = groups.get(label);
    if (group) group.push(entry);
    else groups.set(label, [entry]);
  }
  return { results, groups };
}
