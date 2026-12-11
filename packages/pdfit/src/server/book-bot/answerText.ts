export const CONTROL_MARKERS = ['<tool_call>', '</tool_call>', '<function='];
const INLINE_MARKUP = /(`+).*?\1|!?\[(?:\\.|[^\\\]])*\][ \t]*(?:\((?:\\.|[^()\\]|\([^()]*\))*\)|\[[^\]]*\])|<[^>]*>/g;
const BARE_VIEWER_URL = /(?:^|(?<=[\t (]))\/viewer\/[^\s<>()[\]`"']+\?page=[1-9]\d*(?=$|[\s).,!?;:\]])/g;
const PDF_PAGE_MARKER = /(?<!\\)\[\s*PDF\s+p\.\s*([1-9]\d*)\s*\]/gi;
const NAMED_PAGE_SUFFIX = /([ \t」』”’"'*_\[(]+)(?:PDF[ \t]+)?(?:(?:p{1,2}\.[ \t]*|pages?[ \t]+)([1-9]\d*)|([1-9]\d*)[ \t]*(?:페이지|쪽))(?=$|[^\p{L}\p{N}])/giu;
const MAX_CITATION_LINE_LENGTH = 4096;

export interface BookBotOtherCitation {
  filename: string;
  title?: string;
  page: number;
  markdown: string;
}

export function bookBotCitationMarkdown(label: string, url: string): string {
  const escaped = label.replace(/\s+/g, ' ').replace(/[&<>[\]\\`*_]/g, (character) => `&#${character.charCodeAt(0)};`);
  return `[${escaped}](${url})`;
}

// See docs/book-bot.md#related-book-citations.
export function normalizeBookBotOtherCitations(answer: string, currentFilename: string, citations: ReadonlyMap<string, BookBotOtherCitation>): string {
  if (!citations.size) return answer;
  const currentName = currentFilename.replace(/\.pdf$/i, '').toLowerCase();
  const currentTitle = currentName.normalize('NFC').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  const namedCitations = new Map<number, Array<{ names: string[]; url: string }>>();
  for (const [url, { filename, title, page }] of citations) {
    if (filename.toLowerCase() === currentFilename.toLowerCase()) continue;
    const references = namedCitations.get(page) ?? [];
    const names = [filename.toLowerCase()];
    if (title && title.toLowerCase() !== currentTitle) names.push(title.toLowerCase());
    references.push({ names, url });
    namedCitations.set(page, references);
  }
  let fence = '';
  return answer.split('\n').map((line, index) => {
    if (index === 0 && /^TITLE:/i.test(line)) return line;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && !line.trim().slice(marker.length)) fence = '';
      return line;
    }
    if (marker) { fence = marker; return line; }
    if (line.length > MAX_CITATION_LINE_LENGTH || /^(?: {4}|\t| {0,3}\[[^\]]+\]:)/.test(line)) return line;

    const edits: Array<{ start: number; end: number; text: string }> = [];
    const urls: Array<{ start: number; end: number; reference: BookBotOtherCitation }> = [];
    const pages: Array<{ start: number; end: number; page: number }> = [];
    const collect = (start: number, end: number) => {
      const prose = line.slice(start, end);
      for (const match of prose.matchAll(BARE_VIEWER_URL)) {
        const reference = citations.get(match[0]);
        if (reference) urls.push({ start: start + match.index, end: start + match.index + match[0].length, reference });
      }
      for (const match of prose.matchAll(PDF_PAGE_MARKER)) {
        pages.push({ start: start + match.index, end: start + match.index + match[0].length, page: Number(match[1]) });
      }
      for (const match of prose.matchAll(NAMED_PAGE_SUFFIX)) {
        const [, separator, englishPage, koreanPage] = match;
        const references = namedCitations.get(Number(englishPage ?? koreanPage)) ?? [];
        const named = references.flatMap(({ names, url }) => {
          const name = names.find(name => {
            const first = match.index - name.length;
            return first >= 0 && (first === 0 || /[\s([{"'“‘「『*_]/u.test(prose[first - 1])) &&
              prose.slice(first, match.index).toLowerCase() === name;
          });
          return name ? [{ name, url }] : [];
        });
        if (named.length !== 1) continue;
        const [{ name, url }] = named;
        const first = /^[ \t]+$/.test(separator) ? match.index - name.length : match.index + separator.length;
        const last = match.index + match[0].length;
        edits.push({ start: start + first, end: start + last, text: bookBotCitationMarkdown(prose.slice(first, last), url) });
      }
    };
    let offset = 0;
    for (const match of line.matchAll(INLINE_MARKUP)) {
      collect(offset, match.index);
      offset = match.index + match[0].length;
    }
    collect(offset, line.length);

    if (!edits.length && urls.length === 1 && pages.length === 1) {
      const [url] = urls;
      const [page] = pages;
      const { reference } = url;
      // A comparison can contain a valid current-book marker for the same page.
      if (page.page === reference.page && page.end < url.start && line.lastIndexOf('/viewer/') === url.start &&
          line.indexOf('/viewer/') === url.start && !line.toLowerCase().includes(currentName) &&
          line.slice(0, page.start).toLowerCase().includes(reference.filename.toLowerCase()) &&
          !/[.!?。！？]\s/u.test(line.slice(page.end, url.start))) {
        edits.push({ start: page.start, end: page.end, text: reference.markdown });
      }
    }
    edits.push(...urls.map(({ start, end, reference }) => ({ start, end, text: reference.markdown })));
    for (const { start, end, text } of edits.sort((left, right) => right.start - left.start)) {
      line = line.slice(0, start) + text + line.slice(end);
    }
    return line;
  }).join('\n');
}

export function hasBookBotControlText(text: string): boolean {
  const lower = text.toLowerCase();
  return CONTROL_MARKERS.some((marker) => lower.includes(marker));
}

export function assertBookBotAnswerText(text: string): void {
  if (hasBookBotControlText(text)) {
    throw Object.assign(new Error('The model returned tool markup in the book reply.'), { code: 'unexpected_tool_markup' });
  }
}

export function filterBookBotAnswerDeltas(emit: (text: string) => void) {
  let pending = '';
  return {
    write(chunk: string): void {
      const text = pending + chunk;
      assertBookBotAnswerText(text);
      const lastOpening = text.lastIndexOf('<');
      const suffix = lastOpening < 0 ? '' : text.slice(lastOpening).toLowerCase();
      const cut = suffix && CONTROL_MARKERS.some((marker) => marker.startsWith(suffix)) ? lastOpening : text.length;
      pending = text.slice(cut);
      if (cut) emit(text.slice(0, cut));
    },
    flush(): void {
      if (pending) emit(pending);
      pending = '';
    },
  };
}
