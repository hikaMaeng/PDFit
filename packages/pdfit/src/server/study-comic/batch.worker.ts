import type { StudyBatch } from '../../common/protocol/study-comic/batch.js';
import { defineTask } from '../tasks/taskProtocol.js';

export type Lane = 'prepare' | 'comic';
export type Input = { lane: Lane; batch: StudyBatch | null };
export type Selection = { id: string; book: number; section?: number; inspect?: boolean } | null;

// Keep the next OCR independent of long scene checks. Inside each lane preserve the snapshot order.
export function selectNext({ lane, batch }: Input): Selection {
  if (!batch || batch.status !== 'running') return null;
  // A previously incomplete earlier book can become ready while a later comic is running.
  if (lane === 'comic') {
    for (const [index, book] of batch.books.entries()) {
      const at = book.sections?.findIndex(s => s.state === 'waiting') ?? -1;
      if (book.stage === 'comic' && at >= 0) return { id: batch.id, book: index, section: at };
    }
  } else {
    const ready = batch.books.findIndex(b => b.stage === 'outline');
    if (ready >= 0) return { id: batch.id, book: ready };
  }
  for (const [index, book] of batch.books.entries()) {
    if (lane === 'prepare') {
      if (book.stage !== 'ocr') continue;
      if ((book.checkAfter ?? 0) > Date.now()) {
        const next = batch.books.findIndex(b => b.stage === 'ocr' && !b.checked && !b.startedAt);
        if (next >= 0) return { id: batch.id, book: next, inspect: true };
      }
      return { id: batch.id, book: index };
    } else if (book.stage === 'comic') {
      const section = book.sections?.findIndex(s => s.state === 'pending' || s.state === 'waiting') ?? -1;
      if (section !== -1) return { id: batch.id, book: index, section };
    }
  }
  return null;
}
export default defineTask<Input, Selection>({ run: selectNext });
