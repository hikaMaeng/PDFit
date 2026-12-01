import { isBookCommentReferencePage } from '../book-comments/index.js';

export type BookBotTranscriptPart = { index: number } & (
  { kind: 'text' | 'thinking'; text: string } |
  { kind: 'tool'; name: string; status?: 'running' | 'done' | 'empty' | 'prepared' | 'failed' | 'limited';
    arguments?: string; result?: string; page?: number; resultCount?: number }
);

export function parseBookBotTranscriptPart(value: unknown): BookBotTranscriptPart | null {
  if (!value || typeof value !== 'object') return null;
  const { index, kind, text, name, status, arguments: args, result, page, resultCount } = value as Record<string, unknown>;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return null;
  if (kind === 'text' || kind === 'thinking') {
    return typeof text === 'string' && text.length <= 256 * 1024 ? { index, kind, text } : null;
  }
  if (kind !== 'tool' || typeof name !== 'string' || !name.length || name.length > 128 ||
      (status !== undefined && status !== 'running' && status !== 'done' && status !== 'empty' && status !== 'prepared' && status !== 'failed' && status !== 'limited') ||
      (args !== undefined && (typeof args !== 'string' || args.length > 32 * 1024)) ||
      (result !== undefined && typeof result !== 'string') || (page !== undefined && !isBookCommentReferencePage(page)) ||
      (resultCount !== undefined && (typeof resultCount !== 'number' || !Number.isSafeInteger(resultCount) || resultCount < 0))) return null;
  return { index, kind, name, status, arguments: args, result, page, resultCount };
}
