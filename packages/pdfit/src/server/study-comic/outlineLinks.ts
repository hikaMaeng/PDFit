import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';

type OutlinePage = { page: number; text: string };
type Heading = { kind: 'chapter' | 'section' | 'practice' | 'other'; id: string; title: string };
type PrintedLink = { index: number; printed: number };
type Targets = { headings: Heading[]; numbered: Map<string, Set<number>>; byTitlePart: Map<string, Set<number>> };

const contentsTitle = /^(?:목\s*차|차\s*례|(?:table of )?contents)$/i;
const printedSuffix = /(?:\s+|[.·…|]+)(\d{1,5})[.\s|]*$/;
const sectionNumber = /(?:^|\s)(\d{1,3}(?:\s*[.-]\s*\d{1,3}(?:\s+\d(?=\s*(?:_|-(?!\s*\d))))?)+)(?=[\s_.:]|-(?!\s*\d)|$)/;
const compact = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function normalize(text: string) {
  return text.normalize('NFKC').replace(/[‐‑‒–—−]/g, '-').replace(/^[\s#>*•]+/, '').trim();
}

function heading(text: string, combined = false): Heading {
  const line = normalize(text);
  const section = sectionNumber.exec(line);
  if (section && (section.index === 0 || combined)) {
    const id = section[1].split(/[.-]/).map(part => Number(part.replace(/\s/g, ''))).join('.');
    return { kind: 'section', id,
      title: compact(line.slice(section.index + section[0].length)) };
  }
  const chapter = /^(?:chapter\s*(\d{1,3})\b|제?\s*(\d{1,3})\s*장(?=\s|[.:]|$))/i.exec(line);
  if (chapter) return { kind: 'chapter', id: String(Number(chapter[1] ?? chapter[2])), title: compact(line.slice(chapter[0].length)) };
  const practice = /^(?:실\s*습|exercise)\s*(\d{1,3})(?!\d)/i.exec(line);
  if (practice) return { kind: 'practice', id: String(Number(practice[1])), title: compact(line.slice(practice[0].length)) };
  return { kind: 'other', id: '', title: compact(line) };
}

function similarity(expected: string, actual: string): number {
  if (!expected || !actual) return 0;
  if (expected === actual) return 1;
  const length = Math.max(expected.length, actual.length);
  if (Math.min(expected.length, actual.length) < length / 2) return 0;
  const distances = Array.from({ length: actual.length + 1 }, (_, index) => index);
  for (let i = 0; i < expected.length; i++) {
    let diagonal = distances[0];
    distances[0] = i + 1;
    for (let j = 0; j < actual.length; j++) {
      const above = distances[j + 1];
      distances[j + 1] = Math.min(above + 1, distances[j] + 1, diagonal + Number(expected[i] !== actual[j]));
      diagonal = above;
    }
  }
  return 1 - distances[actual.length] / length;
}

function headingKey({ kind, id }: Heading) { return `${kind}:${id}`; }

function titleParts(title: string) {
  return title.length < 2 ? [title] : Array.from({ length: title.length - 1 }, (_, i) => title.slice(i, i + 2));
}

function record<K>(map: Map<K, Set<number>>, key: K, value: number) {
  const known = map.get(key);
  if (known) known.add(value);
  else map.set(key, new Set([value]));
}

function printedLinks(lines: string[], targets: Targets): PrintedLink[] {
  const links: PrintedLink[] = [];
  for (let end = 0; end < lines.length; end++) {
    const tail = printedSuffix.exec(lines[end]) ?? /^\d{1,5}$/.exec(lines[end]);
    if (!tail) continue;
    const printed = Number(tail[1] ?? tail[0]);
    if (!printed) continue;
    const ending = lines[end].slice(0, tail.index);
    const scores = new Map<number, number>();
    for (let start = end; start >= Math.max(0, end - 2); start--) {
      const raw = [...lines.slice(start, end), ending].join(' ');
      if (raw.length > 180 || lines.slice(start, end).some(line => printedSuffix.test(line))) continue;
      const found = heading(raw, true);
      const numbered = found.kind !== 'other';
      const candidateIndices = numbered ? targets.numbered.get(headingKey(found)) ?? [] :
        new Set(titleParts(found.title).flatMap(part => [...(targets.byTitlePart.get(part) ?? [])]));
      for (const index of candidateIndices) {
        const expected = targets.headings[index];
        if (expected.kind === 'chapter' || !expected.title) continue;
        const score = similarity(expected.title, found.title);
        if (score < (numbered ? 0.55 : 0.75)) continue;
        scores.set(index, Math.max(scores.get(index) ?? 0, score + (numbered ? 0.25 : 0)));
      }
    }
    const [first, second] = [...scores].sort((a, b) => b[1] - a[1]);
    if (first && (!second || first[1] - second[1] >= 0.08)) links.push({ index: first[0], printed });
  }
  return links;
}

function chapterOverview(lines: string[], targets: Targets): string | undefined {
  if (lines.length > 32) return;
  const matches = new Set<string>();
  const roots = new Set<string>();
  for (const line of lines) {
    const h = heading(line);
    if (h.kind !== 'section' || ![...(targets.numbered.get(headingKey(h)) ?? [])]
      .some(index => similarity(targets.headings[index].title, h.title) >= 0.55)) continue;
    matches.add(h.id);
    roots.add(h.id.split('.')[0]);
  }
  if (roots.size === 1 && matches.size >= 3 && matches.size * 2 >= lines.length) return [...roots][0];
}

function single(values: Set<number> | undefined): number | undefined {
  return values?.size === 1 ? values.values().next().value : undefined;
}

/** Links only pages supported by distinct body headings or corroborated printed contents. */
export function linkBatchOutline(entries: BookOutlineEntry[], pages: OutlinePage[], total: number) {
  const targets: Targets = { headings: entries.map(entry => heading(entry.title)), numbered: new Map(), byTitlePart: new Map() };
  for (const [index, h] of targets.headings.entries()) {
    if (h.kind !== 'other') record(targets.numbered, headingKey(h), index);
    for (const part of titleParts(h.title)) record(targets.byTitlePart, part, index);
  }
  const printed = new Map<number, Set<number>>();
  const body = new Map<number, Set<number>>();
  const overviews = new Map<number, Set<number>>();
  const excluded = new Set<number>();
  const sourcePages = new Set<number>();
  const frontMatterLimit = Math.min(32, Math.max(4, Math.ceil(total / 4)));
  let contentsThrough = 0;
  for (const { page, text } of pages) {
    if (!Number.isSafeInteger(page) || page < 1 || page > total) continue;
    sourcePages.add(page);
    const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
    const marker = page <= frontMatterLimit && lines.slice(0, 5).some(line => contentsTitle.test(line));
    if (marker || (page > 1 && page === contentsThrough + 1 && page <= frontMatterLimit)) {
      const links = printedLinks(lines, targets);
      const count = new Set(links.map(link => link.index)).size;
      if (marker || (count >= 3 && count * 2 >= lines.length)) {
        for (const link of links) record(printed, link.index, link.printed);
        excluded.add(page);
        contentsThrough = page;
        continue;
      }
    }
    const root = chapterOverview(lines, targets);
    if (root !== undefined) {
      const index = single(targets.numbered.get(`chapter:${root}`));
      if (index !== undefined) record(overviews, index, page);
      excluded.add(page);
      continue;
    }
    for (let start = 0; start < Math.min(5, lines.length); start++) {
      for (let end = start + 1; end <= Math.min(start + 3, lines.length); end++) {
        const text = lines.slice(start, end).join(' ');
        if (text.length > 170) break;
        const found = heading(text);
        const matching = [...(targets.numbered.get(headingKey(found)) ?? [])]
          .map(index => ({ index, score: similarity(targets.headings[index].title, found.title) }))
          .sort((a, b) => b.score - a.score);
        const [first, second] = matching;
        if (first && first.score >= 0.75 && (!second || first.score - second.score >= 0.08)) record(body, first.index, page);
      }
    }
  }
  const offsets = new Map<number, Set<number>>();
  for (const [index, printedPages] of printed) {
    const page = single(body.get(index));
    const number = single(printedPages);
    if (page !== undefined && number !== undefined) record(offsets, page - number, page);
  }
  const [leading, other] = [...offsets].sort((a, b) => b[1].size - a[1].size);
  const offset = leading && leading[1].size >= 3 && (!other || leading[1].size > other[1].size * 2) ? leading[0] : undefined;

  const fixed = entries.map((entry, index) => entry.page !== null &&
    (!excluded.has(entry.page) || overviews.get(index)?.has(entry.page)) ? entry.page : null);
  let next = total;
  const upper = fixed.map(() => next);
  for (let i = fixed.length - 1; i >= 0; i--) {
    upper[i] = next;
    if (fixed[i] !== null) next = fixed[i]!;
  }
  let previous = 1;
  return entries.map((entry, index) => {
    const current = fixed[index];
    if (current !== null) {
      previous = Math.max(previous, current);
      return entry;
    }
    const direct = single(overviews.get(index) ?? body.get(index));
    const number = single(printed.get(index));
    const inferred = offset !== undefined && number !== undefined ? number + offset : undefined;
    const printedPage = inferred !== undefined && sourcePages.has(inferred) && !excluded.has(inferred) ? inferred : undefined;
    if (direct !== undefined && printedPage !== undefined && direct !== printedPage) return entry;
    const candidate = direct ?? printedPage;
    if (candidate === undefined || candidate < previous || candidate > upper[index]) return entry;
    previous = candidate;
    return { ...entry, page: candidate };
  });
}
