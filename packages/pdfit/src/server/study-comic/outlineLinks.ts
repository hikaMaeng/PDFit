import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import { decoratedContentsPages } from '../book-bot/outlineOcr.js';

type OutlinePage = { page: number; text: string };
type Heading = { kind: 'chapter' | 'section' | 'practice' | 'part' | 'other'; id: string; title: string };
type PrintedLink = { index: number; printed: number };
type Targets = { headings: Heading[]; numbered: Map<string, Set<number>>; byTitlePart: Map<string, Set<number>> };

const contentsTitle = /^(?:목\s*차|차\s*례|(?:table of )?contents)$/i;
const volumeTitle = /^(?:제\s*)?(\d{1,3})\s*부(?=[\s.:])/;
const printedSuffix = /(?:\s+|[.·…|]+)(\d{1,5})[.\s|]*$/;
const sectionNumber = /(?:^|\s)(\d{1,3}(?:\s*[.-]\s*\d{1,3}(?:\s+\d(?=\s*(?:_|-(?!\s*\d))))?)+)(?=[\s_.:]|-(?!\s*\d)|$)/;
const compact = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function normalize(text: string) {
  return text.normalize('NFKC').replace(/[‐‑‒–—−]/g, '-').replace(/^[\s#>*•]+/, '').trim();
}

function heading(text: string, combined = false): Heading {
  const line = normalize(text).replace(/^(\d{1,3}(?:\.\d{1,3})+)(?=[\p{L}‘’'“”"])/u, '$1 ');
  const part = /^p\s*a\s*r\s*t\s*(\d{1,3})(?!\.\d)(?=[\s.:]|$)/i.exec(line);
  if (part) return { kind: 'part', id: String(Number(part[1])), title: compact(line.slice(part[0].length)) };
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

// Printed contents often include a level below the PDF bookmarks. Those rows
// establish continuity only. They must never supply a page for their parent.
function detailedContents(lines: string[], targets: Targets, total: number) {
  let nested = 0;
  const numbers: number[] = [];
  for (const line of lines) {
    const suffix = printedSuffix.exec(line);
    if (!suffix || !Number(suffix[1]) || Number(suffix[1]) > total) continue;
    const row = heading(line.slice(0, suffix.index));
    if (row.kind !== 'section' || !/\p{L}/u.test(row.title)) continue;
    const parent = row.id.slice(0, row.id.lastIndexOf('.'));
    if (parent.includes('.') && targets.numbered.has('section:' + parent)) nested++;
    else if (!targets.numbered.has(headingKey(row))) continue;
    numbers.push(Number(suffix[1]));
  }
  return nested >= 2 && numbers.length >= 5 && numbers.length * 2 >= lines.length &&
    new Set(numbers).size >= 3 && numbers.every((n, i) => !i || n >= numbers[i - 1]);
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

// A missing list numeral is common in OCR. Never equate two different explicit
// numerals, or match a version suffix as an outline destination.
function listTitle(text: string) {
  const line = normalize(text);
  const section = /^((?:[1-9]\d{0,2}|[A-Z])(?:\.[1-9]\d{0,2}){1,4})\.?\s+(.+)$/iu.exec(line);
  if (section) {
    const name = compact(section[2]);
    if ((name.match(/\p{L}/gu)?.length ?? 0) < 3 || /^(?:latest|stable|current|beta|alpha|release|version|build|rc)\d*$/i.test(name)) return;
    return { name, prefix: section[1].toLowerCase() };
  }
  if (/^(?:q?uni?t\s*)?\d+[.-]\d/iu.test(line)) return;
  const unit = /^q?uni?t\s*(\d{1,3})\s+/iu.exec(line);
  const number = unit ?? /^(\d{1,2})[.)]?\s+/.exec(line);
  const name = compact(line.slice(number?.[0].length ?? 0));
  if ((name.match(/\p{L}/gu)?.length ?? 0) < 3) return;
  return { name, prefix: number ? (unit ? 'unit' : '') + Number(number[1]) : '' };
}

function unmarkedContents(entries: BookOutlineEntry[], pages: OutlinePage[], limit: number, total: number, targets: Targets) {
  const titles = entries.map(entry => listTitle(entry.title));
  const byName = new Map<string, Set<number>>();
  titles.forEach((title, index) => { if (title) record(byName, title.name, index); });
  function matches(text: string) {
    const key = listTitle(text);
    if (!key) return [];
    return [...(byName.get(key.name) ?? [])].filter(index => {
      const expected = titles[index]!.prefix;
      // Section and appendix paths are part of the heading, unlike an optional list bullet.
      if (expected.includes('.') || key.prefix.includes('.')) return key.prefix === expected;
      return !key.prefix || !expected || key.prefix === expected;
    });
  }
  const candidates = new Map<number, PrintedLink[]>();
  const detailed = new Set<number>();
  for (const { page, text } of pages) {
    if (page < 1 || page > limit) continue;
    const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
    if (lines.length < 6 || lines.slice(0, 5).some(line => contentsTitle.test(line))) continue;
    const rows = lines.flatMap(line => {
      const suffix = /(?:\s+|[.·…]{2,}|\|)\s*(\d{1,4})$/.exec(line);
      if (!suffix || !Number(suffix[1]) || Number(suffix[1]) > total) return [];
      return [{ indices: matches(line.slice(0, suffix.index)), printed: Number(suffix[1]) }];
    });
    if (rows.length * 2 < lines.length) continue;
    const links: PrintedLink[] = [];
    let nextUnique = 0;
    for (const [i, row] of rows.entries()) {
      const last = links.at(-1);
      if (last && row.printed < last.printed) continue;
      nextUnique = Math.max(i + 1, nextUnique);
      while (nextUnique < rows.length && rows[nextUnique].indices.length !== 1) nextUnique++;
      const next = rows[nextUnique];
      const indices = row.indices.filter(index => index > (last?.index ?? -1) && index < (next?.indices[0] ?? entries.length));
      if (indices.length === 1) links.push({ index: indices[0], printed: row.printed });
    }
    if (new Set(links.map(link => link.printed)).size < 3 ||
        new Set(links.map(link => titles[link.index]!.name)).size < 3) continue;
    // Extra subheadings can outnumber the bookmarked sections. Require both
    // ordered exact title matches and numbered descendants of known sections.
    if (detailedContents(lines, targets, total)) detailed.add(page);
    if (detailed.has(page) || (links.length >= 6 && links.length * 3 >= lines.length)) candidates.set(page, links);
  }
  // Require independent, ordered evidence on two consecutive sheets.
  const confirmed = new Map<number, PrintedLink[]>();
  for (const [page, links] of candidates) {
    const next = candidates.get(page + 1);
    const last = links.at(-1)!;
    if (next && last.index < next[0].index && last.printed <= next[0].printed) {
      confirmed.set(page, links);
      confirmed.set(page + 1, next);
    }
  }
  return { confirmed, matches, hasDetails: [...confirmed.keys()].some(page => detailed.has(page)) };
}

// A short divider lists several chapters of one volume, but starts none of them.
function volumeContents(lines: string[], targets: Targets, titles: Map<string, Set<number>>) {
  if (lines.length < 3 || lines.length > 32) return;
  const indices: number[] = [];
  for (const line of lines) {
    const h = heading(line);
    const index = h.kind === 'chapter' ? single(targets.numbered.get(headingKey(h))) : single(titles.get(compact(line)));
    if (index === undefined || similarity(targets.headings[index].title, h.title) < 0.75) continue;
    const prior = indices.at(-1);
    if (prior !== undefined && (index <= prior || Number(targets.headings[prior].id) + 1 !== Number(targets.headings[index].id))) return;
    indices.push(index);
  }
  if (indices.length >= 3 && indices.length * 2 >= lines.length) return indices[0];
}

// Both numbering sequences must run continuously. A closing note after the
// last Part is independent, even if it follows the last volume immediately.
function partGroups(entries: BookOutlineEntry[], headings: Heading[]) {
  const parents: number[] = [];
  const parts: number[] = [];
  for (const [index, entry] of entries.entries()) {
    // A repaired flat list keeps its original positional keys. A PDF with
    // its own nested paths already expresses the author's parent sections.
    if (entry.key !== String(index)) return;
    const volume = volumeTitle.exec(normalize(entry.title));
    const h = headings[index];
    if (volume) {
      if (Number(volume[1]) !== parents.length + 1 || headings[index + 1]?.kind !== 'part') return;
      parents.push(index);
    } else if (h.kind === 'part') {
      if (!parents.length || !h.title || Number(h.id) !== parts.length + 1) return;
      parts.push(index);
    } else if (index < entries.length - 1 || entry.depth !== 0 || /^part\d/.test(h.title)) return;
  }
  if (parents.length < 2) return;
  let previous = 0;
  for (const i of parts) {
    const page = entries[i].page;
    if (!page || page <= previous) return;
    previous = page;
  }
  const closing = entries[parts.at(-1)! + 1];
  if (closing && (!closing.page || closing.page <= previous)) return;
  return { parents, parts };
}

function restorePartGroups(entries: BookOutlineEntry[], headings: Heading[], body: Map<number, Set<number>>,
  contents: string[][]) {
  if (entries.some(e => e.depth !== 0) || !entries.some(e => e.page === null)) return entries;
  const groups = partGroups(entries, headings);
  if (!groups || groups.parents.some(i => entries[i].page !== null)) return entries;
  const { parents, parts } = groups;
  // Require a matching printed list in its original order. OCR may split
  // letters in "Part" or confuse a character, but not change an ordinal.
  if (!contents.some(lines => lines.length === entries.length && entries.every(({ title }, i) => {
    const line = lines[i];
    if (!line) return false;
    const volume = volumeTitle.exec(normalize(title));
    if (volume && volumeTitle.exec(line)?.[1] !== volume[1]) return false;
    if (headings[i].kind === 'part' && headingKey(heading(line)) !== headingKey(headings[i])) return false;
    return similarity(compact(normalize(title)), compact(line)) >= 0.85;
  }))) return entries;
  if (parts.some(i => single(body.get(i)) !== entries[i].page)) return entries;
  const linked = entries.slice();
  for (const i of parts) linked[i] = { ...entries[i], depth: 1 };
  for (const i of parents) linked[i] = { ...entries[i], page: entries[i + 1].page };
  return linked;
}

export function sharedPartParents(entries: BookOutlineEntry[]) {
  if (!entries.some(e => e.depth === 1)) return [];
  const groups = partGroups(entries, entries.map(entry => heading(entry.title)));
  if (!groups || groups.parts.some(i => entries[i].depth !== 1) ||
      groups.parents.some(i => entries[i].depth !== 0 || entries[i].page !== entries[i + 1].page)) return [];
  return groups.parents;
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
  const chapterTitles = new Map<string, Set<number>>();
  for (const [i, target] of targets.headings.entries()) {
    if (target.kind === 'chapter' && target.title.length >= 4) record(chapterTitles, target.title, i);
  }
  const overviews = new Map<number, Set<number>>();
  const excluded = new Set<number>();
  const sourcePages = new Set<number>();
  const contents: string[][] = [];
  let volumeHeading = false;
  const frontMatterLimit = Math.min(32, Math.max(4, Math.ceil(total / 4)));
  const decorated = decoratedContentsPages(pages, total);
  const unmarked = unmarkedContents(entries, pages, frontMatterLimit, total, targets);
  const dividers = new Map<number, number>();
  const shortPages = new Map<number, string[]>();
  const chapterStarts: { index: number; page: number; folio: number; titleMatches: boolean }[] = [];
  let contentsThrough = 0;
  for (const { page, text } of pages) {
    if (!Number.isSafeInteger(page) || page < 1 || page > total) continue;
    const rows = unmarked.confirmed.get(page);
    if (rows) {
      for (const row of rows) record(printed, row.index, row.printed);
      if ((contentsThrough && page === contentsThrough + 1) || unmarked.hasDetails) contentsThrough = page;
      excluded.add(page);
      continue;
    }
    if (decorated.get(page) === null) {
      excluded.add(page);
      continue;
    }
    sourcePages.add(page);
    const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
    const markerAt = decorated.get(page) ?? (page <= frontMatterLimit ? lines.slice(0, 5).findIndex(line => contentsTitle.test(line)) : -1);
    const marker = decorated.has(page) || markerAt !== -1;
    if (marker) contents.push(lines.slice(markerAt + 1).filter(line => !/^\d+$/.test(line)));
    if (marker || (page > 1 && page === contentsThrough + 1 && page <= frontMatterLimit)) {
      const links = printedLinks(lines, targets);
      const count = new Set(links.map(link => link.index)).size;
      if (marker || (count >= 3 && count * 2 >= lines.length) || detailedContents(lines, targets, total)) {
        for (const link of links) record(printed, link.index, link.printed);
        excluded.add(page);
        contentsThrough = page;
        continue;
      }
    }
    if (unmarked.hasDetails) {
      const first = volumeContents(lines, targets, chapterTitles);
      if (first !== undefined) {
        dividers.set(page, first);
        excluded.add(page);
        continue;
      }
      if (lines.length <= 5) shortPages.set(page, lines);
      const last = lines.at(-1) ?? '';
      const folio = printedSuffix.exec(last);
      const footer = folio && /^(\d{1,3})\s*장\s*(.+)$/.exec(last.slice(0, folio.index));
      if (footer && folio) {
        const index = single(targets.numbered.get('chapter:' + Number(footer[1])));
        const title = compact(footer[2]);
        if (index !== undefined && title.length >= 4 && similarity(targets.headings[index].title, title) >= 0.8) {
          chapterStarts.push({ index, page, folio: Number(folio[1]), titleMatches: compact(lines[0]) === title });
        }
      }
    }
    const root = chapterOverview(lines, targets);
    if (root !== undefined) {
      const index = single(targets.numbered.get(`chapter:${root}`));
      if (index !== undefined) record(overviews, index, page);
      excluded.add(page);
      continue;
    }
    // A numbered section can start partway down a text page. Beyond the
    // heading area accept only a single, complete line with its own number.
    if (unmarked.hasDetails) {
      for (const line of lines.slice(5)) {
        if (line.length > 170 || !/^\d+\./.test(line)) continue;
        const found = heading(line);
        if (found.kind !== 'section') continue;
        const index = single(targets.numbered.get(headingKey(found)));
        if (index === undefined) continue;
        const title = targets.headings[index].title;
        if (title && (found.title === title ||
          (title.length >= 10 && found.title.length === title.length && similarity(title, found.title) >= 0.9))) {
          record(body, index, page);
        }
      }
    }
    for (let start = 0; start < Math.min(5, lines.length); start++) {
      if (volumeTitle.test(lines[start])) volumeHeading = true;
      // A separate CHAPTER label can have a damaged numeral. Accept only the
      // complete, unique title on the next line(s), never a guessed numeral.
      if (/^chapter\s*[()\[\]OUil| ]{0,4}$/i.test(lines[start])) {
        for (let length = 1; length <= 2; length++) {
          const index = single(chapterTitles.get(compact(lines.slice(start + 1, start + 1 + length).join(''))));
          if (index !== undefined) record(body, index, page);
        }
      }
      for (let end = start + 1; end <= Math.min(start + 3, lines.length); end++) {
        const text = lines.slice(start, end).join(' ');
        if (text.length > 170) break;
        const found = heading(text);
        if (unmarked.confirmed.size && found.kind === 'other') {
          const exact = unmarked.matches(text);
          if (exact.length === 1) record(body, exact[0], page);
        }
        const folio = start === 0 || end === lines.length ? printedSuffix.exec(lines[end - 1])?.[1] : undefined;
        const matching = [...(targets.numbered.get(headingKey(found)) ?? [])]
          .filter(index => !folio || found.title !== targets.headings[index].title + folio)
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

  if (offset !== undefined) {
    for (const { index, page, folio, titleMatches } of chapterStarts) {
      if (page !== folio + offset || excluded.has(page)) continue;
      // A repeated footer alone does not identify the opening. If the first
      // line is damaged, the preceding list and first section must agree.
      const child = targets.headings[index + 1];
      if (titleMatches || (dividers.get(page - 1) === index && child?.kind === 'section' &&
          child.id === targets.headings[index].id + '.1' && single(body.get(index + 1)) === page + 1 &&
          single(printed.get(index + 1)) === folio + 1)) record(body, index, page);
    }
    const contentsStart = Math.min(...unmarked.confirmed.keys());
    for (const [page, first] of dividers) {
      const parent = entries[first - 1];
      const lines = shortPages.get(page - 1);
      if (!parent || !lines || parent.depth >= entries[first].depth || excluded.has(page - 1)) continue;
      const volume = volumeTitle.exec(normalize(parent.title));
      if (!volume) continue;
      const title = compact(normalize(parent.title).slice(volume[0].length));
      if (title.length >= 4 && lines.some((_, start) =>
        lines.slice(start).some((_, end) => compact(lines.slice(start, start + end + 1).join('')) === title))) {
        // A preface may repeat the volume heading. Only discard those earlier
        // mentions when the volume, chapter list and first opening all agree.
        const hits = body.get(first - 1);
        if (hits && single(body.get(first)) === page + 1) {
          for (const hit of hits) if (hit < contentsStart) hits.delete(hit);
        }
        record(body, first - 1, page - 1);
      }
    }
  }
  const fixed = entries.map((entry, index) => entry.page !== null &&
    (!excluded.has(entry.page) || overviews.get(index)?.has(entry.page)) ? entry.page : null);
  // A reference list can repeat an exact chapter heading hundreds of pages
  // later. Bound it independently of the saved links before walking in order.
  const displaced = new Set<number>();
  if (offset !== undefined) {
    for (const [index, chapter] of targets.headings.entries()) {
      if (chapter.kind !== 'chapter') continue;
      let limit: number | undefined;
      for (let i = index + 1; i < entries.length; i++) {
        const child = targets.headings[i];
        if (child.kind === 'chapter' || child.kind === 'part') break;
        if (child.kind !== 'section' || !child.id.startsWith(chapter.id + '.')) continue;
        const number = single(printed.get(i));
        if (number === undefined) continue;
        const page = number + offset;
        if (!sourcePages.has(page) || excluded.has(page) || single(body.get(i)) !== page) continue;
        // A conflicting saved section can belong to another edition or a
        // repeated chapter. Do not move its parent on this evidence.
        if (fixed[i] !== null && fixed[i] !== page) {
          limit = undefined;
          break;
        }
        limit = Math.min(limit ?? total, page);
      }
      if (limit === undefined) continue;
      const hits = body.get(index);
      if (hits) for (const page of hits) if (page > limit) hits.delete(page);
      if ((fixed[index] ?? 0) > limit) {
        fixed[index] = null;
        displaced.add(index);
      }
    }
  }
  let next = total;
  const upper = fixed.map(() => next);
  for (let i = fixed.length - 1; i >= 0; i--) {
    upper[i] = next;
    if (fixed[i] !== null) next = fixed[i]!;
  }
  let previous = 1;
  const linked = entries.map((entry, index) => {
    const current = fixed[index];
    if (current !== null) {
      previous = Math.max(previous, current);
      return entry;
    }
    const direct = single(overviews.get(index) ?? body.get(index));
    const number = single(printed.get(index));
    const inferred = offset !== undefined && number !== undefined ? number + offset : undefined;
    const printedPage = inferred !== undefined && sourcePages.has(inferred) && !excluded.has(inferred) ? inferred : undefined;
    // Clear only proven false links when no replacement is safe.
    const unresolved = entry.page !== null && (unmarked.confirmed.has(entry.page) || dividers.has(entry.page) || displaced.has(index))
      ? { ...entry, page: null } : entry;
    if (direct !== undefined && printedPage !== undefined && direct !== printedPage) return unresolved;
    const candidate = direct ?? printedPage;
    if (candidate === undefined || candidate < previous || candidate > upper[index]) return unresolved;
    previous = candidate;
    return { ...entry, page: candidate };
  });
  return volumeHeading ? linked : restorePartGroups(linked, targets.headings, body, contents);
}
