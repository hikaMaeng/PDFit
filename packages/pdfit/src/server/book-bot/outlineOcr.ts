import { BOOK_OUTLINE_MAX_ENTRIES, BOOK_OUTLINE_MAX_TITLE_LENGTH, type BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import { outlineTextEntries, parseOutlineText, type OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';
import type { SavedPageReader } from './types.js';

const compact = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const HEADING_NUMBER = /^(?:chapter\s+)?(\d{1,3}(?:\.\d{1,3})*)(?:[.:]\s*|\s+|$)(.*)$/i;
const CONTENTS_TITLE = /^(?:목\s*차|차\s*례|(?:table of )?contents)$/i;
const DECORATED_TITLE = /^[^\p{L}]{0,5}(?:목\s*차|차\s*례|(?:table of )?contents)[^\p{L}]{0,5}$/iu;
const CONTENTS_LEADER = /[.·…]{2,}\s*\d{1,5}$/u;
const CHAPTER_HEADING = /^(?:chapter\s+(\d{1,3})\b|제?\s*(\d{1,3})\s*장(?=\s|[.:]|$))\s*[.:]?\s*(.*)$/i;
const SECTION_HEADING = /^([1-9]\d{0,2}(?:\.\d{1,3})+)(?:[.\s]*_\s*|\.?\s+)(.+)$/;
const VERSION_ONLY = /^v?\d+(?:\.\d+){2,}(?:[-+][\w.-]+)?(?:\s*(?:\([^)]{1,30}\)|latest|stable|current|beta|alpha))?$/i;
const PRINTED_SUFFIX = /\s+(?:\|\s*)?(\d{1,5})$/;
const CONTENTS_COLUMN = /(?:\s{2,}|[.…·・|]\s*)(\d{1,5})$/u;
const RUNNING_CHAPTER = /^(?:chapter\s+(\d{1,3})\b|제?\s*(\d{1,3})\s*장)\s*[.:]?\s*(.+)$/i;
const CHAPTER_INTRO = /^(?:이번 장에서 다루는 내용|이 장에서 다루는 내용|in this chapter|what this chapter covers)[:：]?$/i;
const REFERENCE_HEADING = /^(?:\d{1,5}\s*)?(?:참고\s*문헌|references|bibliography|works cited)[:：]?$/i;
const REFERENCE_ENTRY = /^\[\s*\d+\s*\]/u;
const EPILOGUE_HEADING = /^(?:에필로그|epilogue)(?:\s|[:：]|$)/i;
const APPENDIX_HEADING = /^(?:부록|appendix)(?:\s|[:：]|$)/i;

type BodyPage = { page: number; lines: string[]; overview: boolean; opener?: string; resumedRoot?: number; runningRoot?: string };
type NumberedBodySection = { page: number; number: number[]; title: string };
type BackMatterHeading = { page: number; title: string; kind: 'epilogue' | 'appendix' | 'references' };

function printedRows(lines: string[], title: string, keepHeadings = false): OutlineTextRow[] {
  const normalized: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const next = lines[i + 1];
    if (SECTION_HEADING.test(line) && !PRINTED_SUFFIX.test(line) && next &&
        !SECTION_HEADING.test(next) && !CHAPTER_HEADING.test(next) && PRINTED_SUFFIX.test(next)) {
      line += ` ${next}`;
      i++;
    }
    if (!/\p{L}/u.test(line)) continue;
    // Each numbered contents row is evidence even when decorations break the page-wide suffix heuristic.
    if (!CONTENTS_LEADER.test(line) && (SECTION_HEADING.test(line) || /\|\s*\d{1,5}$/.test(line))) {
      line = line.replace(PRINTED_SUFFIX, ' ... $1');
    }
    normalized.push(line);
  }
  const rows = parseOutlineText(normalized.join('\n'), title);
  if (!keepHeadings) return rows.filter(row => row.printed !== null);
  // Preserve an unpaginated heading only next to printed sections of the same chapter.
  const roots = new Set(rows.filter(row => row.printed && row.index).map(row => row.index.split('.')[0]));
  return rows.filter(row => {
    if (row.printed !== null) return true;
    const chapter = CHAPTER_HEADING.exec(row.title);
    if (chapter && chapter[3]) return roots.has(chapter[1] ?? chapter[2]);
    return SECTION_HEADING.test(row.title) && roots.has(row.index.split('.')[0]) && !VERSION_ONLY.test(row.title);
  });
}

function unmarkedContentsList(lines: string[]): boolean {
  const destinations = lines.flatMap(line => {
    const printed = CONTENTS_COLUMN.exec(line)?.[1];
    return printed && SECTION_HEADING.test(line) ? [Number(printed)] : [];
  });
  if (destinations.length < 4 || destinations.length * 2 < lines.length ||
      new Set(destinations).size < 3) return false;
  return destinations.filter((destination, i) => i === 0 || destination >= destinations[i - 1]).length * 4 >= destinations.length * 3;
}

function chapterList(lines: string[]): string[] {
  const chapters = lines.flatMap(line => {
    const heading = CHAPTER_HEADING.exec(line);
    return heading && bodyTitle(heading[3]) ? [heading[1] ?? heading[2]] : [];
  });
  return chapters.length >= 3 && chapters.length * 4 >= lines.length * 3 &&
    chapters.every((chapter, i) => i === 0 || Number(chapter) === Number(chapters[i - 1]) + 1) ? chapters : [];
}

function sectionOverview(lines: string[]): boolean {
  const sections = lines.flatMap(line => {
    const match = SECTION_HEADING.exec(line);
    return match && !VERSION_ONLY.test(line) && line.length <= 170 ? [match[1]] : [];
  });
  return sections.length >= 3 && sections.length * 2 >= lines.length &&
    new Set(sections.map(number => number.slice(0, number.lastIndexOf('.')))).size === 1 &&
    lines.every(line => line.length <= 170);
}

// The first 32-page read contains the entire marker search window. Both the
// extractor and the destination matcher must exclude the same contents pages.
export function decoratedContentsPages(pages: { page: number; text: string }[], total: number) {
  const limit = Math.min(32, Math.max(4, Math.ceil(total / 4)));
  const candidates = new Map<number, { marker: number; decorated: boolean; dense: boolean }>();
  // An isolated decorated list is neither a confirmed contents sheet nor a body destination.
  const markers = new Map<number, number | null>();
  for (const { page, text } of pages) {
    if (page < 1 || page > limit) continue;
    const lines = text.normalize('NFKC').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const marker = lines.slice(0, 5).findIndex(line => DECORATED_TITLE.test(line));
    const rows = lines.slice(marker + 1);
    const printed = rows.filter(line => CONTENTS_LEADER.test(line) ||
      (SECTION_HEADING.test(line) && PRINTED_SUFFIX.test(line)) || /\|\s*\d{1,5}$/.test(line));
    const decorated = marker >= 0 && !CONTENTS_TITLE.test(lines[marker]);
    if (decorated && printed.length >= 2) markers.set(page, null);
    if (sectionOverview(rows)) continue;
    const chapters = rows.filter(line => CHAPTER_HEADING.test(line)).length;
    const dense = printed.length >= 2 && (printed.length + chapters) * 2 >= rows.length;
    if (!dense && !(marker >= 0 && printed.length && chapters >= 2)) continue;
    candidates.set(page, { marker, decorated, dense });
  }
  for (const [page, row] of candidates) {
    if (!row.decorated || !(candidates.get(page + 1)?.dense || candidates.get(page - 1)?.dense)) continue;
    markers.set(page, row.marker);
    for (let n = page + 1; candidates.get(n)?.dense; n++) markers.set(n, candidates.get(n)!.marker);
  }
  return markers;
}

function printedTitleNumber(line: string, bookTitle: string): number | null {
  const titled = /^(\d{1,5})\s*(?:\|\s*)?(.+)$/.exec(line);
  const label = compact(titled?.[2] ?? '');
  return titled && label.length >= 6 && bookTitle.startsWith(label) ? Number(titled[1]) : null;
}

function printedFooter(lines: string[], bookTitle: string): number | null {
  const last = lines.at(-1) ?? '';
  const footer = /^(\d{1,5})$/.exec(last)?.[1]
    ?? /^(?:part|chapter)\s*\d+.*\s(\d{1,5})$/i.exec(last)?.[1];
  return footer ? Number(footer) : printedTitleNumber(last, bookTitle);
}

function mapPrintedContents(rows: OutlineTextRow[], pages: Map<number, { lines: string[]; footer: number | null }>) {
  const entries = outlineTextEntries(rows);
  const titles = new Set<string>();
  const repeated = new Set<string>();
  for (const row of rows) {
    const key = compact(row.title);
    if (titles.has(key)) repeated.add(key);
    titles.add(key);
  }
  const headings = new Map<string, Set<number>>();
  const offsets = new Map<number, number[]>();
  for (const [page, { lines, footer }] of pages) {
    if (footer && Math.abs(page - footer) <= 100) {
      const offset = page - footer;
      const anchors = offsets.get(offset) ?? [];
      anchors.push(page);
      offsets.set(offset, anchors);
    }
    for (let i = 0; i < lines.length; i++) {
      const first = compact(lines[i]);
      for (const key of [first, first + compact(lines[i + 1] ?? '')]) {
        if (!titles.has(key)) continue;
        const hits = headings.get(key) ?? new Set<number>();
        hits.add(page);
        headings.set(key, hits);
      }
    }
  }
  let previous = 0;
  let matched = 0;
  for (const [i, row] of rows.entries()) {
    const printed = Number(row.printed);
    const direct = [...(headings.get(compact(row.title)) ?? [])].filter(page => page >= previous);
    const inferred = Number.isInteger(printed) && printed > 0 ? [...offsets].flatMap(([offset, anchors]) => {
      const page = printed + offset;
      const evidence = pages.get(page);
      if (!evidence || page < previous || (evidence.footer !== null && evidence.footer !== printed) ||
          anchors.length < 3 || !anchors.some(anchor => Math.abs(anchor - page) <= 8)) return [];
      return [page];
    }) : [];
    const confirmed = inferred.filter(page => direct.includes(page));
    // A lone surviving "Summary" heading may belong to a later chapter.
    const choices = confirmed.length ? confirmed : direct.length && !repeated.has(compact(row.title)) ? direct : inferred;
    if (choices.length === 1) {
      entries[i].page = previous = choices[0];
      if (row.printed !== null) matched++;
    }
  }
  return { entries, matched };
}

function bodyTitle(line: string | undefined): line is string {
  return Boolean(line && line.length <= 170 && /\p{L}/u.test(line) && !/^\s*[•·]/u.test(line) &&
    !/[.。]$/.test(line) && !CHAPTER_HEADING.test(line) && !SECTION_HEADING.test(line) &&
    !REFERENCE_ENTRY.test(line) && !CONTENTS_TITLE.test(line) && !CHAPTER_INTRO.test(line));
}

function chapterOpener(lines: string[]): string | undefined {
  const marker = lines.slice(0, 8).findIndex(line => CHAPTER_INTRO.test(line.replace(/\s+/g, ' ')));
  if (marker < 1) return;
  const heading = lines[marker - 1];
  const title = CHAPTER_HEADING.exec(heading)?.[3] || heading;
  if (bodyTitle(title)) return title;
}

function ordinaryChapter(lines: string[]) {
  for (const [index, line] of lines.slice(0, 4).entries()) {
    const heading = CHAPTER_HEADING.exec(line);
    if (!heading) continue;
    const root = Number(heading[1] ?? heading[2]);
    const title = heading[3] || lines[index + 1];
    if (root > 0 && bodyTitle(title) && !CONTENTS_LEADER.test(title)) {
      return { root, title, after: index + (heading[3] ? 1 : 2) };
    }
  }
}

function bodySection(line: string) {
  const section = SECTION_HEADING.exec(line);
  if (section && bodyTitle(section[2]) && !CONTENTS_LEADER.test(line) && !VERSION_ONLY.test(line)) return section;
}

function backMatterHeading(page: number, lines: string[], hasCitations: boolean, referenceStart: boolean): BackMatterHeading | undefined {
  for (const title of lines.slice(0, 5)) {
    if (referenceStart && REFERENCE_HEADING.test(title) && !/^\d/.test(title)) return { page, title, kind: 'references' };
    if (hasCitations || !bodyTitle(title)) continue;
    if (EPILOGUE_HEADING.test(title)) return { page, title, kind: 'epilogue' };
    if (APPENDIX_HEADING.test(title)) return { page, title, kind: 'appendix' };
  }
}

function compareNumber(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// Keep the longest run in document order so one broken numeral cannot hide later headings.
function orderedSections(candidates: NumberedBodySection[]): NumberedBodySection[] {
  const ends: number[] = [];
  const predecessors: number[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const { number } = candidates[i];
    let first = 0;
    let last = ends.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (compareNumber(candidates[ends[middle]].number, number) < 0) first = middle + 1;
      else last = middle;
    }
    if (first < ends.length && compareNumber(candidates[ends[first]].number, number) === 0) continue;
    predecessors[i] = first > 0 ? ends[first - 1] : -1;
    ends[first] = i;
  }
  const result: NumberedBodySection[] = [];
  for (let i = ends.at(-1) ?? -1; i >= 0; i = predecessors[i]) result.push(candidates[i]);
  return result.reverse();
}

function chapterOutline(pages: BodyPage[], backMatter: BackMatterHeading[]): BookOutlineEntry[] | null {
  const starts = pages.flatMap((page, i) => page.opener ? [i] : []);
  if (starts.filter(i => pages[i].resumedRoot === undefined).length < 2) return null;
  const body: BookOutlineEntry[] = [];
  let previousRoot = 0;
  for (const [index, first] of starts.entries()) {
    const start = pages[first];
    const last = starts[index + 1] ?? pages.length;
    const tailStart = index === starts.length - 1
      ? backMatter.find(heading => heading.page > start.page && heading.kind !== 'references')?.page
      : undefined;
    const roots = new Map<number, NumberedBodySection[]>();
    for (let i = first; i < last; i++) {
      const { page, lines, overview, opener, resumedRoot } = pages[i];
      if ((tailStart !== undefined && page >= tailStart) || lines.slice(0, 3).some(line => APPENDIX_HEADING.test(line))) break;
      if (overview || (opener && resumedRoot === undefined)) continue;
      for (const line of lines) {
        const section = bodySection(line);
        if (!section) continue;
        const number = section[1].split('.').map(Number);
        const headings = roots.get(number[0]) ?? [];
        headings.push({ page, number, title: line });
        roots.set(number[0], headings);
      }
    }
    const corroborated = start.resumedRoot === undefined ? [...roots].flatMap(([root, headings]) => {
      const sections = orderedSections(headings);
      const firstSection = sections.find(({ number }) => number.length === 2 && number[1] === 1);
      return firstSection && sections.some(({ number, page }) => number.length === 2 && number[1] > 1 && page > firstSection.page)
        ? [{ root, sections }] : [];
    }) : [{ root: start.resumedRoot, sections: orderedSections(roots.get(start.resumedRoot) ?? []) }];
    if (corroborated.length !== 1 || corroborated[0].root <= previousRoot) return null;
    const { root, sections } = corroborated[0];
    previousRoot = root;
    body.push({ key: String(body.length), title: `${root}장 ${start.opener}`, depth: 0, page: start.page });
    for (const { page, number, title } of sections) {
      if (body.length >= BOOK_OUTLINE_MAX_ENTRIES) return body;
      const depth = Math.min(31, number.length - 1, body[body.length - 1].depth + 1);
      body.push({ key: String(body.length), title, depth, page });
    }
    if (body.length >= BOOK_OUTLINE_MAX_ENTRIES) return body;
  }
  const after = body.at(-1)?.page ?? 0;
  const added = new Set<BackMatterHeading['kind']>();
  for (const { page, title, kind } of backMatter) {
    if (page <= after || added.has(kind) || body.length >= BOOK_OUTLINE_MAX_ENTRIES) continue;
    added.add(kind);
    body.push({ key: String(body.length), title, depth: 0, page });
  }
  return body;
}

function bodyWithoutRunningChapters(pages: BodyPage[], partStarts: Map<number, string>): BodyPage[] {
  const groups = new Map<string, Set<number>>();
  const margins = pages.map(({ page, lines }) => {
    const last = lines.length - 1;
    const edges = new Set([0, last]);
    for (let index = last; index > 0 && last - index < 2 && [...lines[index]].length <= 2; index--) {
      edges.add(index - 1);
    }
    return [...edges].flatMap(index => {
      const line = lines[index] ?? '';
      const printed = PRINTED_SUFFIX.exec(line);
      if (!printed) return [];
      const offset = Number(printed[1]) - page;
      const heading = RUNNING_CHAPTER.exec(line.slice(0, printed.index));
      if (!heading || !bodyTitle(heading[3]) || Math.abs(offset) > 100) return [];
      const number = heading[1] ?? heading[2];
      const title = heading[3];
      const label = compact(title);
      const group = number + ':' + label + ':' + offset;
      const occurrences = groups.get(group) ?? new Set<number>();
      occurrences.add(page);
      groups.set(group, occurrences);
      return [{ index, number, title, label, group }];
    });
  });
  // The same label must recur in the margin while the printed page number advances.
  return pages.map((bodyPage, i) => {
    const { page, lines } = bodyPage;
    const running = margins[i].filter(({ group }) => (groups.get(group)?.size ?? 0) >= 2);
    if (!running.length) return bodyPage;
    const bodyLines = lines.filter((_, index) => !running.some(heading => heading.index === index));
    const opening = running.find(({ group }) => groups.get(group)?.values().next().value === page);
    if (opening) {
      const { number, title, label } = opening;
      const top = bodyLines.slice(0, 3);
      const explicit = top.some(line => {
        const chapter = CHAPTER_HEADING.exec(line);
        return chapter && (chapter[1] ?? chapter[2]) === number;
      });
      const titleLine = top.find(line => compact(line) === label);
      const followingSection = partStarts.get(page) === number && pages.slice(i, i + 3)
        .some(next => next.page <= page + 2 && next.lines.some(line => bodySection(line)?.[1] === number + '.1'));
      if (!explicit && (titleLine || followingSection)) {
        const labelText = titleLine && titleLine.length > title.length ? titleLine : title;
        const prefix = /^chapter\s/i.test(lines[opening.index]) ? 'Chapter ' + number : number + '장';
        bodyLines.unshift(prefix + ' ' + labelText);
      }
    }
    const runningRoot = running.every(heading => heading.number === running[0].number) ? running[0].number : undefined;
    return { ...bodyPage, lines: bodyLines, runningRoot };
  });
}

function legacyBodyOutline(pages: BodyPage[], title: string): BookOutlineEntry[] {
  // Only strip a glued printed page prefix at the margin when the offset is known.
  const offsets = new Map<number, number>();
  for (const { page, lines } of pages) {
    const numbers = new Set([printedTitleNumber(lines[0] ?? '', title), printedTitleNumber(lines.at(-1) ?? '', title)]);
    for (const number of numbers) if (number !== null) {
      const offset = number - page;
      offsets.set(offset, (offsets.get(offset) ?? 0) + 1);
    }
  }
  const body: BookOutlineEntry[] = [];
  const seen = new Set<string>();
  const chapterTitles = new Map<string, string>();
  let chapter: string | undefined;
  for (const { page, lines, overview, runningRoot } of pages) {
    if (overview) continue;
    for (const [index, line] of lines.entries()) {
      const heading = CHAPTER_HEADING.exec(line);
      const section = SECTION_HEADING.exec(line);
      if (!heading && !section || CONTENTS_LEADER.test(line) || VERSION_ONLY.test(line)) continue;
      const glued = /^([1-9]\d{2,})장/u.exec(line)?.[1];
      if (glued && (index === 0 || index === lines.length - 1) && [1, 2].some(length =>
        (offsets.get(Number(glued.slice(0, -length)) - page) ?? 0) >= 2)) continue;
      const number = heading ? heading[1] ?? heading[2] : section![1];
      const headingTitle = heading ? heading[3] || lines[index + 1] : section![2];
      if (!bodyTitle(headingTitle)) continue;
      const [root, ...levels] = number.split('.');
      if (!heading && chapter !== undefined && root !== chapter) continue;
      const normalizedTitle = compact(headingTitle);
      if (heading) {
        const earlierTitle = chapterTitles.get(root);
        // A sentence can start with another chapter's title and a grammatical particle.
        if (chapter !== undefined && runningRoot === chapter && Number(root) < Number(chapter) && earlierTitle &&
            normalizedTitle.startsWith(earlierTitle) && /^(?:에서|에게|을|를)/u.test(normalizedTitle.slice(earlierTitle.length))) continue;
        chapter = root;
        chapterTitles.set(root, normalizedTitle);
      }
      const display = heading && !heading[3] ? `${line} ${headingTitle}` : line;
      const signature = `${number}:${normalizedTitle}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      const depth = Math.min(31, Math.max(0, levels.length - (chapter === undefined ? 1 : 0)));
      body.push({ key: String(body.length), title: display, depth: Math.min(depth, (body.at(-1)?.depth ?? -1) + 1), page });
      if (body.length >= BOOK_OUTLINE_MAX_ENTRIES) return body;
    }
  }
  return body;
}

// See docs/book-bot.md#outline-from-saved-ocr.
export async function buildOutlineFromSavedOcr(book: BookBotBook, title: string, total: number, store: SavedPageReader) {
  const bodyPages: BodyPage[] = [];
  const backMatter: BackMatterHeading[] = [];
  const partStarts = new Map<number, string>();
  const frontMatterLimit = Math.min(32, Math.max(4, Math.ceil(total / 4)));
  const contents: OutlineTextRow[] = [];
  const pagesByNumber = new Map<number, { lines: string[]; footer: number | null }>();
  const titleKey = compact(title);
  let contentsPage = 0;
  let references = false;
  let pendingChapter: { root: number; heading: BodyPage } | undefined;
  let scanned = 0;
  for (let first = 1; first <= total; first += 32) {
    const pages = await store.pages(book, [{ first, last: Math.min(total, first + 31) }]);
    const decorated = decoratedContentsPages(pages, total);
    for (const { page, text } of pages) {
      scanned++;
      if (decorated.get(page) === null) continue;
      const lines = text.normalize('NFKC').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const marker = decorated.get(page) ?? (page <= frontMatterLimit ? lines.slice(0, 5).findIndex(line => CONTENTS_TITLE.test(line)) : -1);
      const continuation = contentsPage === page - 1 && contentsPage > 0;
      const leaders = lines.filter(line => CONTENTS_LEADER.test(line)).length;
      if (decorated.has(page) || marker !== -1 || continuation || leaders >= 3) {
        const printed = printedRows(lines.slice(marker + 1), title, decorated.has(page));
        if (decorated.has(page) || marker !== -1 || (continuation && printed.length >= 2 && printed.length * 2 >= lines.length)) {
          contents.push(...printed);
          contentsPage = page;
          continue;
        }
        if (leaders >= 3) continue;
      }
      if (page <= frontMatterLimit && unmarkedContentsList(lines)) continue;
      const chapterNumbers = chapterList(lines);
      if (chapterNumbers.length) {
        partStarts.set(page + 1, chapterNumbers[0]);
        continue;
      }
      const overview = sectionOverview(lines);
      if (!overview) pagesByNumber.set(page, { lines, footer: printedFooter(lines, titleKey) });
      const opener = chapterOpener(lines);
      const hasCitations = lines.some(line => REFERENCE_ENTRY.test(line) || REFERENCE_ENTRY.test(CHAPTER_HEADING.exec(line)?.[3] ?? ''));
      const referenceStart = hasCitations && lines.slice(0, 5).some(line => REFERENCE_HEADING.test(line));
      const boundary = backMatterHeading(page, lines, hasCitations, referenceStart);
      if (boundary) backMatter.push(boundary);
      const bodyPage: BodyPage = { page, lines, overview, opener };
      if (referenceStart || (references && hasCitations)) {
        references = true;
        pendingChapter = undefined;
      } else if (opener) {
        references = false;
        pendingChapter = undefined;
      } else if (references) {
        // Bibliographies repeat chapter numbers. Require a section with the same
        // number or body prose on the opening page before resuming.
        const chapter = !overview ? ordinaryChapter(lines) : undefined;
        if (chapter && chapter.root !== pendingChapter?.root) {
          bodyPage.opener = chapter.title;
          bodyPage.resumedRoot = chapter.root;
          pendingChapter = { root: chapter.root, heading: bodyPage };
        }
        const matchingSection = pendingChapter && !overview && lines.some(line =>
          Number(bodySection(line)?.[1].split('.')[0]) === pendingChapter?.root);
        const openingProse = chapter && chapter.root === pendingChapter?.root &&
          lines.slice(chapter.after).filter(line => line.length >= 35 &&
            /\p{L}/u.test(line) && /[.!?。]$/u.test(line) && !CHAPTER_HEADING.test(line) && !SECTION_HEADING.test(line)).length >= 2;
        if (pendingChapter && (matchingSection || openingProse)) {
          if (pendingChapter.heading !== bodyPage) bodyPages.push(pendingChapter.heading);
          references = false;
          pendingChapter = undefined;
        }
      }
      if (!references) bodyPages.push(bodyPage);
    }
  }
  if (contents.length >= 2) {
    const rows = parseOutlineText(contents.slice(0, BOOK_OUTLINE_MAX_ENTRIES)
      .map(row => row.printed === null ? row.title : `${row.title} ... ${row.printed}`).join('\n'), title);
    const matched = mapPrintedContents(rows, pagesByNumber);
    if (matched.matched >= Math.max(2, rows.filter(row => row.printed !== null).length / 2)) {
      return { entries: matched.entries, scanned, source: 'printed_contents' as const };
    }
  }
  const body = bodyWithoutRunningChapters(bodyPages, partStarts);
  return { entries: chapterOutline(body, backMatter) ?? legacyBodyOutline(body, titleKey), scanned, source: 'body_headings' as const };
}

export async function numberOutlineTitlesFromOcr(book: BookBotBook, outline: BookOutlineEntry[], total: number, store: SavedPageReader,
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
export async function matchSavedOutline(book: BookBotBook, outline: BookOutlineEntry[], total: number, store: SavedPageReader) {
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
