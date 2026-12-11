export const BOOK_BOT_WEB_SEARCH = 'search_web';

export function parseBookBotWebUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
