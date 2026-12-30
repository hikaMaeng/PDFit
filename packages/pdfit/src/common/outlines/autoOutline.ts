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
  return { index, dense, strong, marked: index >= 0 && (numbered.length || body.filter(s => heading.test(s)).length >= 2) };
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
    for (const line of page.slice(inspect(page).index + 1)) {
      if (/^\d+$/.test(line)) {
        const previous = lines.at(-1);
        if (previous && !folio.test(previous)) lines[lines.length - 1] += ' ... ' + line;
      } else if (/\p{L}/u.test(line) && !marker.test(compact(line)) && !/^(?:[ivxlcdm]+|(?:목차|차례|contents)\s*\d+)$/i.test(line)) {
        lines.push(line.replace(/\s+(\d{1,5})$/, (suffix, number) =>
          /^(chapter|part)\s+\d+$/i.test(line) ? suffix : ' ... ' + number));
      }
    }
  }
  const rows = parseOutlineText(lines.join('\n'));
  const printed = rows.filter(row => row.printed).length;
  return rows.filter(row => row.printed || heading.test(row.title) || !printed || printed * 2 < rows.length);
}

// Index the titles once. Each page contributes at most one score per entry, even for repeated running heads.
function matcher(rows: OutlineTextRow[]) {
  const exact = new Map<string, number[]>(), sections = new Map<string, number[]>();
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
      for (const text of [line, line + (lines[at + 1] ?? '')]) {
        const key = compact(text);
        const matches = exact.get(key);
        if (matches?.length === 1) record(matches[0], titles[matches[0]] === key ? 3 : 2);
        const index = /^(\d+(?:\s*\.\s*\d+)+)/.exec(text)?.[1]?.replace(/\s/g, '');
        if (index && !folio.test(text)) {
          for (const i of sections.get(index) ?? []) {
            if (key.length >= 5 && titleSimilarity(titles[i], key) >= 0.8 && key.length <= titles[i].length * 1.2) record(i, 1);
          }
        }
      }
    });
    if (found.size >= 5 || (found.size >= 3 && found.size * 3 >= lines.length)) return;
    for (const [i, score] of found) hits[i].set(page, score);
  }

  function resolve() {
    const entries = outlineTextEntries(rows);
    // Neighbouring unique headings bound repeated headings. Never use a printed page number as a PDF page.
    const bounds: number[] = [];
    let limit = Infinity;
    for (let i = rows.length - 1; i >= 0; i--) {
      bounds[i] = limit;
      if (hits[i].size === 1) limit = hits[i].keys().next().value!;
    }
    let lower = 1;
    for (const [i, entry] of entries.entries()) {
      const options = [...hits[i]].filter(([page]) => page >= lower && page <= bounds[i])
        .sort((a, b) => b[1] - a[1]);
      if (!options.length || options[0][1] === options[1]?.[1]) continue;
      entry.page = lower = options[0][0];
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
