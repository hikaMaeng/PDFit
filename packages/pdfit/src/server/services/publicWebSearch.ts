import { decodeHtmlText } from '../bookstore-links/searchResults.js';

const SEARCH = 'https://html.duckduckgo.com/html/';
const TITLE = /<a\b(?=[^>]*\sclass=["'][^"']*\bresult__a\b[^"']*["'])(?=[^>]*\shref=["']([^"']+)["'])[^>]*>([\s\S]*?)<\/a>/gi;
const SNIPPET = /<(a|div)\b(?=[^>]*\sclass=["'][^"']*\bresult__snippet\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/i;

export async function searchPublicWeb(query: string, signal: AbortSignal, request: typeof fetch = fetch) {
  const url = new URL(SEARCH);
  url.searchParams.set('q', query);
  const response = await request(url, { redirect: 'error', headers: { Accept: 'text/html' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { status: 'unavailable', matches: [] };
  }
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = '';
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 1024 * 1024) return { status: 'unavailable', matches: [] };
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
  } finally { await reader.cancel().catch(() => undefined); }
  const titles = [...html.matchAll(TITLE)];
  const matches: { title: string; snippet: string; url: string }[] = [];
  for (const [index, hit] of titles.entries()) {
    try {
      let link = new URL(decodeHtmlText(hit[1]), SEARCH);
      if (link.hostname === 'duckduckgo.com' || link.hostname.endsWith('.duckduckgo.com')) {
        const target = link.pathname === '/l/' && link.searchParams.get('uddg');
        if (!target) continue;
        link = new URL(target);
      }
      if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password || matches.some(row => row.url === link.href)) continue;
      const title = decodeHtmlText(hit[2]).slice(0, 220);
      const snippet = decodeHtmlText(SNIPPET.exec(html.slice(hit.index! + hit[0].length, titles[index + 1]?.index))?.[2] ?? '').slice(0, 500);
      if (title) matches.push({ title, snippet, url: link.href });
      if (matches.length === 6) break;
    } catch { /* Ignore malformed links. */ }
  }
  return { status: matches.length || /\bclass=["'][^"']*\bno-results\b/i.test(html) ? 'ok' : 'unavailable', matches };
}
