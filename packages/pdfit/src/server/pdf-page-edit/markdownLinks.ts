import { PDF_DELETED_PAGE_LINK, mapEditedPage, type PdfPageEditChange } from '../../common/protocol/pdf-page-edit/index.js';
import type { PageEditBook } from './journal.js';

export async function moveMarkdownPageLinks(body: string, book: PageEditBook, change: PdfPageEditChange, viewerHost?: string): Promise<string> {
  if (!body.includes('/viewer/')) return body;
  const { fromMarkdown } = await import('mdast-util-from-markdown');
  const pending = [...fromMarkdown(body).children];
  const patches: { start: number; end: number; replacement: string }[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if ('children' in node) pending.push(...node.children as typeof pending);
    if (node.type !== 'link' && node.type !== 'definition') continue;
    const { url, position } = node;
    const base = 'http://pdfit.invalid';
    if (!position || !/^(?:\/viewer\/|https?:\/\/)/i.test(url) || !URL.canParse(url, base)) continue;
    const target = new URL(url, base);
    if ((target.origin !== base && target.host !== viewerHost) || target.searchParams.has('driveFileId') || target.searchParams.has('sample')) continue;
    const parts = /^\/viewer\/([^/]+)\/([^/]+)$/.exec(target.pathname);
    try {
      if (!parts || decodeURIComponent(parts[1]) !== book.folder || decodeURIComponent(parts[2]) !== book.filename) continue;
    } catch { continue; }
    const pageText = target.searchParams.get('page');
    if (!pageText || !/^[1-9]\d*$/.test(pageText) || !Number.isSafeInteger(Number(pageText))) continue;
    const page = mapEditedPage(Number(pageText), change);
    if (page === Number(pageText)) continue;
    const start = position.start.offset!;
    const raw = body.slice(start, position.end.offset);
    const destination = node.type === 'definition' ? /^\[[^\n]+?\]:\s*<?/.exec(raw) : /(?:\]\(\s*<?|^<)(?=(?:https?:\/\/|\/viewer\/))/gi;
    const prefix = destination instanceof RegExp ? [...raw.matchAll(destination)].at(-1) : destination;
    if (!prefix) continue;
    const offset = prefix.index + prefix[0].length;
    const rawUrl = /^[^\s>]+/.exec(raw.slice(offset))?.[0];
    if (!rawUrl?.startsWith(url)) continue;
    const replacement = page === null ? PDF_DELETED_PAGE_LINK : url.replace(/([?&]page=)\d+(?=[&#]|$)/, (_match, key: string) => key + page);
    patches.push({ start: start + offset, end: start + offset + url.length, replacement });
  }
  for (const { start, end, replacement } of patches.sort((a, b) => b.start - a.start)) {
    body = body.slice(0, start) + replacement + body.slice(end);
  }
  return body;
}
