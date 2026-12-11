import { parseBookBotWebUrl } from '../../common/protocol/book-bot/webSearch.js';
import { decodeHtmlText } from '../bookstore-links/searchResults.js';
import { bookBotCitationMarkdown } from './answerText.js';

const endpoint = 'https://html.duckduckgo.com/html/';
const resultTitle = /<a\b(?=[^>]*\sclass=["'][^"']*\bresult__a\b[^"']*["'])(?=[^>]*\shref=["']([^"']+)["'])[^>]*>([\s\S]*?)<\/a>/gi;
const resultSnippet = /<(a|div)\b(?=[^>]*\sclass=["'][^"']*\bresult__snippet\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/i;
const emptyResults = /\bclass=["'][^"']*\bno-results\b/i;

function parseResults(html: string) {
  const matches = [];
  const seen = new Set<string>();
  const titles = [...html.matchAll(resultTitle)];
  for (const [index, [anchor, rawHref, rawTitle]] of titles.entries()) {
    const href = decodeHtmlText(rawHref);
    let link = parseBookBotWebUrl(href.startsWith('//') ? `https:${href}` : href.startsWith('/') ? new URL(href, endpoint).href : href);
    if (link && (link.hostname === 'duckduckgo.com' || link.hostname.endsWith('.duckduckgo.com'))) {
      // Unwrap organic result links. Ads use other redirect paths.
      link = link.pathname === '/l/' ? parseBookBotWebUrl(link.searchParams.get('uddg')) : null;
    }
    if (!link || seen.has(link.href)) continue;
    const title = decodeHtmlText(rawTitle).slice(0, 220);
    if (!title) continue;
    const start = titles[index].index + anchor.length;
    const snippet = decodeHtmlText(resultSnippet.exec(html.slice(start, titles[index + 1]?.index))?.[2] ?? '').slice(0, 500);
    const url = link.href;
    seen.add(url);
    matches.push({ title, url, snippet, citation: bookBotCitationMarkdown(title, `<${url}>`) });
    if (matches.length === 6) break;
  }
  return matches.length || emptyResults.test(html) ? matches : null;
}

// See docs/book-bot.md#answer-context.
export async function searchDuckDuckGo(query: string, request: typeof fetch = fetch) {
  try {
    const url = new URL(endpoint);
    url.searchParams.set('q', query);
    const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(8_000),
      headers: { Accept: 'text/html' } });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    try {
      const decoder = new TextDecoder();
      let bytes = 0;
      let html = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return parseResults(html + decoder.decode());
        bytes += value.byteLength;
        if (bytes > 1024 * 1024) return null;
        html += decoder.decode(value, { stream: true });
      }
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } catch {
    return null;
  }
}
