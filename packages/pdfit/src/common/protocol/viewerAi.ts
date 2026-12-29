export const VIEWER_AI_HEADER = 'X-PDFit-Viewer';
export const VIEWER_AI_CLOSE = '/api/viewer/ai/close';
export const ROBO_REACTIONS = '/api/book-bot/robo/events';

// OCR has its own lifetime. Only the narration endpoints under /ocr use this signal.
export function viewerAiRequest(method: string, path: string) {
  if (method !== 'POST') return false;
  return path === '/api/page-translation' || path === '/api/book-bot/robo' ||
    path === '/api/book-bot/robo/reflect' || path === ROBO_REACTIONS ||
    /^\/api\/ocr\/page\/speech(?:\/script|\/summary(?:\/audio)?)?$/.test(path) ||
    /^\/api\/bot2\/turns(?:\/[^/]+\/(?:receipt|next|begin|heartbeat))?$/.test(path) ||
    /^\/api\/search\/semantic(?:\/book)?$/.test(path) ||
    /^\/api\/tags\/(?:book\/[^/]+\/[^/]+|folder\/[^/]+)\/auto$/.test(path) ||
    /^\/api\/study-comics(?:\/pipeline\/rework|\/tasks\/[^/]+\/retry|\/batch)?$/.test(path) ||
    /^\/api\/study-education\/library\/sets\/[^/]+\/(?:generate|generation\/retry)$/.test(path);
}
