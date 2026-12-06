import { isBookstoreProductUrl } from '../../common/protocol/bookstore-links/index.js';

export function decodeHtmlText(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d{1,7});|&#x([0-9a-f]{1,6});/gi, (entity, decimal: string | undefined, hex: string | undefined) => {
      const code = decimal === undefined ? Number.parseInt(hex ?? '', 16) : Number(decimal);
      return code <= 0x10FFFF ? String.fromCodePoint(code) : entity;
    })
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ').trim();
}

export function yes24BookCandidates(html: string): Array<{ itemId: string; title: string }> {
  return Array.from(html.matchAll(/<a\b(?=[^>]*\bclass=["'][^"']*\bgd_name\b[^"']*["'])(?=[^>]*\bhref=["']\/product\/goods\/(\d+)["'])[^>]*>([\s\S]*?)<\/a>/gi),
    ([, itemId, title]) => ({ itemId, title: decodeHtmlText(title) }));
}

export function kyoboBookCandidates(html: string): Array<{ url: string; title: string }> {
  const books = [];
  for (const [, url, item] of html.matchAll(/<a\b(?=[^>]*\bclass=["']prod_info["'])(?=[^>]*\bhref=["']([^"']+)["'])[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!isBookstoreProductUrl('kyobo', url)) continue;
    const title = item.match(/<span\b[^>]*\bid=["']cmdtName_[SE]\d+["'][^>]*>([\s\S]*)<\/span>/i)?.[1];
    if (title) books.push({ url, title: decodeHtmlText(title).replace(/^\[epub[^\]]*\]/i, '').trim() });
  }
  // Prefer paper books where the same title appears in both formats.
  return books.sort((left, right) => Number(left.url.startsWith('https://ebook-')) - Number(right.url.startsWith('https://ebook-')));
}

export function normalizedBookTitle(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}
