import type { Bot2Command, Bot2Context } from '../common/protocol/bot2/index.js';
import { savedPages } from '../common/savedPages.js';
import type { Bot2RouterOptions } from './types.js';

// Only a validated read of the original, revision-bound local book may bypass
// browser delivery. Never transfer ownership of a UI command to another tab.
export function savedOcrRead(command: Bot2Command, context: Bot2Context, read: Bot2RouterOptions['readSavedPages'], signal: AbortSignal) {
  const { book, revision, pageCount } = context;
  const { action, kind, args } = command;
  if (!read || kind !== 'read' || (action !== 'ocr.read_pages' && action !== 'ocr.read') ||
      context.surface !== 'viewer' || context.viewer?.access !== 'local' || !book || !revision || book.driveFileId ||
      args.driveFileId !== undefined || ((args.folder !== undefined || args.filename !== undefined) &&
        (args.folder !== book.folder || args.filename !== book.filename))) return;
  const target = { folder: book.folder, filename: book.filename };
  return async () => {
    let source: string | undefined;
    const batch = async (indices: number[]) => {
      signal.throwIfAborted();
      const result = await read(target, revision, indices, source);
      signal.throwIfAborted();
      source = result.sourceRevision;
      return result.pages;
    };
    if (action === 'ocr.read') {
      const page = Number(args.page ?? context.page);
      if (!Number.isSafeInteger(page) || page < 1 || (pageCount && page > pageCount)) throw new Error('Invalid page');
      return (await batch([page - 1]))[0] ?? { status: 'missing', page, text: null };
    }
    const last = Math.min(Number(args.to), pageCount ?? Infinity);
    return savedPages(Number(args.from), last, async indices => (await batch(indices)).map(row => row?.text ?? null));
  };
}
