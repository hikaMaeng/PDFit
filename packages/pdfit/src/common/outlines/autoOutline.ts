import { outlineTextEntries, parseOutlineText, readPage, titleSimilarity, type OutlinePageSource, type OutlineTextRow } from './bookstoreOutline.js';
import type { OutlineReadObserver } from './outlineProgress.js';
import type { PdfOutlineResult } from './pdfOutline.js';

type Range = { start: number; end: number };
export interface AutoOutlineRequest {
  range?: Range;
  cached?: (signal: AbortSignal) => Promise<(page: number) => Promise<string | undefined>>;
  extracted(range: Range, rows: OutlineTextRow[]): void;
}

const marker = /^(?:목차|차례|contents|tableofcontents|目次|目录|目錄)$/i;
const runningTitle = /^(?:(?:목차|차례|contents)(?:[ivxlcdm]+|\d+)|(?:[ivxlcdm]+|\d+)(?:목차|차례|contents))$/i;
const chapter = /^(?:(?:chapter|part)\s*\d+|제?\s*\d+\s*[장부편]|appendix\s+[a-z])[\s:._-]+\S/i;
const compact = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const heading = /^(?:(?:chapter|part)\s*\d+|제?\s*\d+\s*[장부편]|\d+(?:\s*\.\s*\d+)+)(?=[\s:._-]|$)/i;
const folio = /(?:\s+|[.·…_⋯∙•|]{2,})\d{1,5}$/;
const clean = (line: string) => line.normalize('NFKC').trim()
  .replace(/^[#>*•\s]+|[*\s]+$/g, '').replace(/\*\*/g, '').replace(/[‐‑‒–—−]/g, '-')
  .replace(/(?:[.·…_⋯∙•]\s*){2,}(\d+)$|\s*[|│]\s*(\d+)\s*[|│]?$/u, ' ... $1$2');

function inspect(lines: string[]) {
  const index = lines.slice(0, 5).findIndex(line => marker.test(compact(line)));
  const body = lines.slice(index + 1).filter(line => /\p{L}/u.test(line));
  const numbered = body.filter(line => folio.test(line) && !/^(chapter|part)\s+\d+$/i.test(line));
  const pages = numbered.map(line => Number(/\d+$/.exec(line)![0]));
  const ascending = pages.filter((p, i) => !i || p >= pages[i - 1]).length >= pages.length * 0.8;
  const dense = ascending && numbered.length >= 2 && numbered.length * 2 >= body.length;
  const strong = dense && new Set(pages).size >= 3 && numbered.some(line => heading.test(line) || /[.…·]{2,}/.test(line));
  return { index, dense, strong, marked: index >= 0 && (numbered.length > 0 || body.filter(s => heading.test(s)).length >= 2) };
}

function locate(pages: Map<number, string[]>) {
  const stats = [...pages].map(([page, lines]) => ({ page, ...inspect(lines) }));
  const first = stats.find(s => s.marked) ?? stats.find(s => s.strong);
  if (!first) return;
  let end = first.page;
  for (const next of stats.slice(first.page)) {
    if (!next.dense && !next.marked) break;
    end = next.page;
  }
  return { start: first.page, end };
}

function extract(pages: Map<number, string[]>, range: Range) {
  const lines: string[] = [];
  for (let n = range.start; n <= range.end; n++) {
    const page = pages.get(n)!;
    const body = page.slice(inspect(page).index + 1).filter(line => !runningTitle.test(compact(line)));
    for (let i = 0; i < body.length; i++) {
      let line = body[i];
      if (/^\d+$/.test(line)) {
        const previous = lines.at(-1);
        if (previous && !folio.test(previous)) lines[lines.length - 1] += ' ... ' + line;
      } else if (/\p{L}/u.test(line) && !marker.test(compact(line)) && !/^[ivxlcdm]+$/i.test(line)) {
        const next = body[i + 1];
        if (next && !folio.test(line) && !chapter.test(line) && !heading.test(next) && folio.test(next)
          && (line.length >= 22 || /^(?:column\b|\d+\.\d+)/i.test(line))) {
          line += ' ' + next;
          i++;
        }
        lines.push(/^(chapter|part)\s+\d+$/i.test(line) ? line : line.replace(/\s+(\d{1,5})$/, ' ... $1'));
      }
    }
  }
  const rows = parseOutlineText(lines.join('\n'));
  const printed = rows.filter(row => row.printed).length;
  let insideChapter = false;
  return rows.filter(row => row.printed || heading.test(row.title) || !printed || printed * 2 < rows.length)
    .map(row => {
      if (chapter.test(row.title)) insideChapter = true;
      else if (/^(?:찾아보기|색인|index|참고문헌|references)$/i.test(row.title)) insideChapter = false;
      else if (insideChapter && !row.depth) row.depth = 1;
      return row;
    });
}

// Small OCR omissions (particles, transliterated vowels) must preserve the order of every other character.
function omission(a: string, b: string) {
  if (a.length === b.length) return false;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.length - short.length > Math.min(3, Math.floor(long.length / 6))) return false;
  let i = 0;
  for (const letter of long) if (letter === short[i]) i++;
  return i === short.length;
}

// Index the titles once. Each page contributes at most one score per entry, even for repeated running heads.
function matcher(rows: OutlineTextRow[]) {
  const exact = new Map<string, number[]>(), sections = new Map<string, number[]>();
  const fragments = new Map<string, number[]>();
  const titles = rows.map(row => compact(row.title));
  function register(map: Map<string, number[]>, key: string, i: number) {
    if (!key) return;
    const list = map.get(key) ?? [];
    list.push(i);
    map.set(key, list);
  }
  rows.forEach((row, i) => {
    register(exact, titles[i], i);
    const bare = compact(row.title.replace(heading, ''));
    if (bare !== titles[i] && bare.length >= 2) register(exact, bare, i);
    if (titles[i].length >= 7) {
      register(fragments, titles[i].slice(0, 2), i);
      register(fragments, titles[i].slice(-3), i);
    }
    register(sections, row.index, i);
  });
  const hits = rows.map(() => new Map<number, number>());
  function add(page: number, lines: string[]) {
    const stats = inspect(lines);
    if (stats.index >= 0 || stats.strong) return;
    const found = new Map<number, number>();
    const record = (i: number, score: number) => found.set(i, Math.max(found.get(i) ?? 0, score));
    lines.forEach((line, at) => {
      if (line.length > 200) return;
      const candidates = [line];
      if (lines[at + 1]) candidates.push(line + lines[at + 1]);
      if (/^(?:chapter|part|appendix|제)$/i.test(line) && lines[at + 2]) {
        const heading = line + lines[at + 1] + lines[at + 2];
        candidates.push(heading);
        if (lines[at + 3]) candidates.push(heading + lines[at + 3]);
      }
      for (const text of candidates) {
        const key = compact(text);
        const matches = exact.get(key);
        for (const i of matches ?? []) {
          if (titles[i] === key || matches?.length === 1) record(i, titles[i] === key ? 3 : 2);
        }
        // Allow minor OCR differences on heading lines, without matching a phrase inside a paragraph.
        if (!matches && key.length >= 6 && !folio.test(text)) {
          for (const part of [key.slice(0, 2), key.slice(-3)]) {
            for (const i of fragments.get(part) ?? []) {
              if (rows[i].index) continue;
              const difference = Math.abs(key.length - titles[i].length);
              if (difference <= 2 && titleSimilarity(titles[i], key) >= 0.8) record(i, 1);
              else if (omission(key, titles[i])) record(i, 0.5);
            }
          }
        }
        const index = /^(\d+(?:\s*\.\s*\d+)+)/.exec(text)?.[1]?.replace(/\s/g, '');
        if (index && !folio.test(text)) {
          for (const i of sections.get(index) ?? []) {
            if (key.length >= 5 && titleSimilarity(titles[i], key) >= 0.8 && key.length <= titles[i].length * 1.2) record(i, 1);
          }
        }
      }
    });
    const distinct = new Set([...found.keys()].map(i => titles[i])).size;
    if (distinct >= 5 || (distinct >= 3 && distinct * 3 >= lines.length)) {
      for (const i of found.keys()) if (!chapter.test(rows[i].title)) found.delete(i);
    }
    for (const [i, score] of found) hits[i].set(page, score);
  }

  function resolve() {
    const entries = outlineTextEntries(rows);
    // Page offsets can change between chapters. Only corroborate a weak text hit with a nearby direct match.
    const printed = rows.map(row => Number(row.printed) || 0);
    const supported = (i: number, page: number) => {
      if (!printed[i]) return false;
      for (let n = Math.max(0, i - 4); n <= Math.min(entries.length - 1, i + 4); n++) {
        if (n === i || !printed[n] || hits[n].size !== 1) continue;
        const expected = page + printed[n] - printed[i];
        if ((hits[n].get(expected) ?? 0) >= 2) return true;
      }
      return false;
    };
    hits.forEach((pages, i) => {
      for (const [page, score] of pages) if (score < 1 && !supported(i, page)) pages.delete(page);
    });
    // Neighbouring unique headings bound repeated headings. Never use a printed page number as a PDF page.
    const bounds: number[] = [];
    let limit = Infinity;
    for (let i = rows.length - 1; i >= 0; i--) {
      bounds[i] = limit;
      if (hits[i].size === 1) limit = hits[i].keys().next().value!;
    }
    let lower = 1;
    const linkedTitles = new Map<string, number>();
    for (const [i, entry] of entries.entries()) {
      const options = [...hits[i]].filter(([page]) => page >= lower && page <= bounds[i] && page !== linkedTitles.get(titles[i]))
        .sort((a, b) => b[1] - a[1]);
      if (!options.length || options[0][1] === options[1]?.[1]) continue;
      entry.page = lower = options[0][0];
      linkedTitles.set(titles[i], entry.page);
    }
    return entries;
  }
  return { add, resolve };
}

export async function autoOutline(source: OutlinePageSource, request: AutoOutlineRequest, signal: AbortSignal,
  observer?: OutlineReadObserver): Promise<PdfOutlineResult> {
  const total = source.numPages;
  const range = request.range;
  const start = range?.start ?? 1, end = range?.end ?? Math.min(32, total);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > total) {
    return { status: 'failed', reason: 'error' };
  }
  const saved = await request.cached?.(signal);
  const front = new Map<number, string[]>();
  async function read(from: number, to: number, stage: 'parse' | 'match', visit: (page: number, lines: string[]) => void) {
    for (let first = from; first <= to; first += 6) {
      signal.throwIfAborted();
      const batch = await Promise.all(Array.from({ length: Math.min(6, to - first + 1) }, async (_, i) => {
        const page = first + i;
        if (front.has(page)) return front.get(page)!;
        const text = await saved?.(page);
        signal.throwIfAborted();
        const lines = text?.trim() ? text.split(/\r?\n/) : (await readPage(source, page)).lines;
        return lines.map(clean).filter(Boolean);
      }));
      signal.throwIfAborted();
      batch.forEach((lines, i) => visit(first + i, lines));
      observer?.stage({ stage, status: 'running', pages: { checked: first - from + batch.length, total: to - from + 1 } });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  await read(start, end, 'parse', (page, lines) => front.set(page, lines));
  const contents = range ?? locate(front);
  const rows = contents ? extract(front, contents) : [];
  observer?.stage({ stage: 'parse', status: rows.length ? 'done' : 'empty' });
  if (!contents || !rows.length) return { status: 'failed', reason: 'empty' };
  request.extracted(contents, rows);
  const match = matcher(rows);
  await read(1, total, 'match', (page, lines) => {
    if (page < contents.start || page > contents.end) match.add(page, lines);
  });
  signal.throwIfAborted();
  const entries = match.resolve();
  const linked = entries.filter(entry => entry.page !== null).length;
  observer?.stage({ stage: 'match', status: linked === entries.length ? 'done' : linked ? 'partial' : 'empty' });
  return { status: 'ok', source: 'text', entries };
}
