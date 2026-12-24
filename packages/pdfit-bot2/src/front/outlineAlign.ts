/**
 * Match outline rows to physical PDF pages from recognized page text.
 * A title usually appears on the printed contents, on a chapter opening page and at the body heading,
 * so listing pages are set aside first and the reading order of the outline resolves the rest.
 */
export type OutlineRow = { key: string; title: string; depth: number; page: number | null };
export type OutlinePageText = { page: number; text: string };
export type OutlineAlignment = {
  rows: OutlineRow[];
  /** Keys whose saved page pointed at a contents or chapter list instead of the heading. */
  corrected: string[];
  unresolved: { key: string; title: string; candidates: number[] }[];
};

type Target = { section: string; title: string };
type Hit = { page: number; score: number };

const compact = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const clean = (value: string) => value.normalize('NFKC').replace(/[‐‑‒–—−]/g, '-').replace(/^[\s#>*•]+/, '').trim();
const sectionPattern = /^(\d{1,3}(?:\s*\.\s*\d{1,3})+)\s*\.?\s*(.*)$/;
const chapterPattern = /^(?:(?:chapter|part)\s*\d{1,3}\b|제?\s*\d{1,3}\s*(?:장|부)(?=\s|[.:]|$))\s*[.:]?\s*/i;
const contentsHeading = /^(?:목\s*차|차\s*례|(?:table of )?contents)$/i;

function parse(value: string): Target {
  const line = clean(value);
  const section = sectionPattern.exec(line);
  if (section) return { section: section[1].replace(/\s/g, ''), title: compact(section[2]) };
  return { section: '', title: compact(line.replace(chapterPattern, '')) };
}

function similarity(expected: string, actual: string): number {
  if (!expected || !actual) return 0;
  if (expected === actual) return 1;
  const length = Math.max(expected.length, actual.length);
  if (Math.min(expected.length, actual.length) < length * 0.6) return 0;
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

/** A trailing page number marks a contents line or a running footer, not a heading. */
const hasFolio = (line: string, target: Target) => /(?:\s+|[.·…|]{2,})\d{1,4}$/.test(line) && !/\d$/.test(target.title);

function lineScore(target: Target, lines: string[], at: number): { score: number; used: number } {
  let best = { score: 0, used: 1 };
  for (let used = 1; used <= 2 && at + used <= lines.length; used++) {
    const text = lines.slice(at, at + used).join(' ');
    if (text.length > 160 || hasFolio(text, target)) continue;
    const found = parse(text);
    let score = 0;
    if (target.section) {
      if (found.section === target.section) {
        const match = similarity(target.title, found.title);
        if (match >= 0.6) score = 1 + match;
      } else if (!found.section && used === 1 && target.title.length >= 8 && similarity(target.title, found.title) >= 0.92) score = 0.8;
    } else if (!found.section && target.title.length >= 3) {
      const match = similarity(target.title, found.title);
      if (match >= 0.88) score = match;
    }
    if (score > best.score) best = { score, used };
  }
  return best;
}

export function alignOutlineRows(rows: OutlineRow[], pages: OutlinePageText[], existingLimit = Number.MAX_SAFE_INTEGER): OutlineAlignment {
  const targets = rows.map(row => parse(row.title));
  const parentOf = rows.map((row, index) => {
    for (let i = index - 1; i >= 0; i--) if (rows[i].depth < row.depth) return i;
    return -1;
  });
  const isChapter = rows.map((_, index) => !targets[index].section && rows[index + 1]?.depth > rows[index].depth);
  // Identical unnumbered titles cannot be told apart by their text.
  const ambiguous = rows.map((_, index) => !targets[index].section &&
    targets.some((other, i) => i !== index && !other.section && other.title === targets[index].title));

  const ordered = pages.filter(page => page.page >= 1 && page.page <= existingLimit).sort((a, b) => a.page - b.page)
    .map(({ page, text }) => ({ page, lines: text.split(/\r?\n/).map(clean).filter(Boolean) }));
  const hits: Hit[][] = rows.map(() => []);
  const listings = new Set<number>(), contents = new Set<number>();
  for (const { page, lines } of ordered) {
    const found = new Map<number, number>();
    const used = new Set<number>(), listed = new Set<number>();
    for (let index = 0; index < rows.length; index++) {
      if (ambiguous[index]) continue;
      for (let at = 0; at < lines.length; at++) {
        const match = lineScore(targets[index], lines, at);
        if (match.score) {
          found.set(index, Math.max(found.get(index) ?? 0, match.score));
          for (let i = at; i < at + match.used; i++) used.add(i);
        }
        // Contents lines carry the printed page number; they count for listing detection only.
        const entry = lines[at].replace(/(?:\s+|[.·…|]{2,})\d{1,4}$/, '');
        const target = targets[index];
        const number = sectionPattern.exec(entry);
        if (target.section && number && number[1].replace(/\s/g, '') === target.section &&
          (!number[2] || similarity(target.title, compact(number[2])) >= 0.6)) { listed.add(index); used.add(at); }
      }
    }
    const distinct = new Set([...found.keys(), ...listed]);
    const marked = lines.slice(0, 4).some(line => contentsHeading.test(line));
    if (marked || distinct.size >= 5 || (distinct.size >= 3 && used.size >= lines.length * 0.3)) {
      listings.add(page);
      // A chapter opening lists one chapter's sections; the printed contents spans several chapters.
      if (marked || new Set([...distinct].filter(index => !isChapter[index]).map(index => parentOf[index])).size > 1) contents.add(page);
      continue;
    }
    for (const [index, score] of found) if (!isChapter[index]) hits[index].push({ page, score });
  }

  // A saved page on a listing page is wrong for a section when the heading itself was found elsewhere.
  const corrected = new Set<number>();
  const saved = rows.map((row, index) => {
    if (row.page === null) return null;
    if (!isChapter[index] && targets[index].section && listings.has(row.page) && hits[index].length) {
      corrected.add(index);
      return null;
    }
    return row.page;
  });

  // Choose the non-decreasing set of pages with the best total evidence; saved links are fixed anchors.
  type Node = { index: number; page: number; total: number; previous: Node | null };
  const nodes: Node[] = [];
  for (let index = 0; index < rows.length; index++) {
    if (isChapter[index]) continue;
    const options = saved[index] === null ? hits[index] : [{ page: saved[index]!, score: 1000 }];
    const added = options.map(({ page, score }) => {
      let previous: Node | null = null;
      for (const node of nodes) if (node.page <= page && (!previous || node.total > previous.total ||
        (node.total === previous.total && node.page < previous.page))) previous = node;
      return { index, page, total: score + (previous?.total ?? 0), previous };
    });
    nodes.push(...added);
  }
  let last: Node | null = null;
  for (const node of nodes) if (!last || node.total > last.total || (node.total === last.total && node.page < last.page)) last = node;
  const result = saved.slice();
  for (let node = last; node; node = node.previous) result[node.index] ??= node.page;

  // A chapter opens on the first page showing its title between the previous section and its own first one.
  for (let index = 0; index < rows.length; index++) {
    if (!isChapter[index] || result[index] !== null) continue;
    let first: number | null = null;
    for (let i = index + 1; i < rows.length && rows[i].depth > rows[index].depth && first === null; i++) first = result[i];
    if (first === null) continue;
    const lower = result.slice(0, index).reduce<number>((max, page) => Math.max(max, page ?? 0), 0);
    const title = targets[index].title;
    const opening = ordered.find(({ page, lines }) => page >= lower && page <= first! && !contents.has(page) &&
      lines.slice(0, 4).some((_, at) => [1, 2].some(used => {
        const found = parse(lines.slice(at, at + used).join(' ')).title;
        return similarity(title, found) >= 0.85 || (found.length >= 8 && title.startsWith(found));
      })));
    if (opening) result[index] = opening.page;
  }

  const output = rows.map((row, index) => ({ ...row, page: result[index] ?? (corrected.has(index) ? row.page : null) }));
  return {
    rows: output,
    corrected: [...corrected].filter(index => result[index] !== null).map(index => rows[index].key),
    unresolved: output.flatMap((row, index) => row.page === null
      ? [{ key: row.key, title: row.title, candidates: hits[index].slice(0, 5).map(hit => hit.page) }] : []),
  };
}
