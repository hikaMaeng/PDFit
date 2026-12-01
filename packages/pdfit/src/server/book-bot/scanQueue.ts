import { EventEmitter } from 'node:events';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import type { BookBotScanJob, BookBotStoredTurn } from './types.js';
import type { BookBotToolActivity } from '../../common/protocol/book-bot/toolActivity.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { BookBotOptions } from './router.js';
import { answerBookQuestion } from './answer.js';
import { createBookBotLibraryTools } from './libraryTools.js';

export const sessionKey = (book: BookBotBook, id: string) => JSON.stringify([book.folder, book.filename, id]);

export function createBotScanQueue(options: BookBotOptions, busy: Set<string>) {
  const { store, pageEdits, library } = options;
  const jobs = store.scanJobs;
  const ocr = library?.ocr;
  if (!jobs || !ocr || !pageEdits) return;
  const events = new EventEmitter();
  events.setMaxListeners(0);
  const known = new Set<string>();
  const waiting: BookBotScanJob[] = [];
  const notices = new Map<string, BookBotScanJob[]>();
  let scanning = false;

  async function deliver(job: BookBotScanJob, key: string) {
    const book = { folder: job.folder, filename: job.filename };
    const session = await store.get(book, job.session);
    if (!session) return;
    const question = `OCR scan of PDF page ${job.page} ${job.ok ? 'completed' : 'failed'}.`;
    const turn = session.turns.find(t => t.id === job.id);
    if (!turn) {
      const saved = await store.saveTurn(book, job.session, session.turns.length, {
        id: job.id, question, answer: '', scanNotice: { page: job.page, ok: !!job.ok },
      }, null, null);
      if (!saved) throw new Error('Scan notice not saved');
    }
    events.emit(key);
    // The notification is already in history, including when no chat model is available.
    let reply: Partial<BookBotStoredTurn> = turn ?? {};
    try {
      if (!reply.answer) {
        const [model, source] = await Promise.all([options.resolveModel(), store.source(book)]);
        if (model && source) {
          const prompt = `${question} This is an automatic viewer notification. Respond in the language of the originating reader request. Continue its reading task if appropriate. Original request: ${job.question}`;
          const tools = createBookBotLibraryTools({ ...library, requestScan: undefined }, store, book, source.title, prompt, source.outline, job.ok ? job.revision : undefined);
          const activity: BookBotToolActivity[] = [];
          const result = await answerBookQuestion({ book, model, source, store, question: prompt, currentPage: job.page, libraryTools: tools,
            searchBook: options.searchBook, turns: session.turns.filter(t => t.id !== job.id), historySummary: session.historySummary,
            onToolActivity: event => { if (event.status !== 'running') activity.push(event); },
            request: options.request ?? fetch });
          reply = { answer: result.answer, parts: result.parts, tools: activity, preparedEdit: tools.preparedEdit, autoApply: tools.preparedEdit ? true : undefined };
        }
      }
    } catch { console.warn('[book-bot] scan follow-up unavailable:', job.id); }
    if (!turn?.answer && reply.answer) await jobs!.saveReply(job.session, job.id, reply);
    const edit = reply.preparedEdit;
    if (edit && !reply.editApplied) {
      try {
        await pageEdits!.write(book, edit.fileRevision, async () => {
          if (!await library?.edits?.apply(book, job.id, edit)) throw new PdfPageEditError('conflict');
          await store.markEditApplied!(book, job.session, job.id);
        });
      } catch (error) {
        if (!(error instanceof PdfPageEditError && error.code === 'conflict') && (error as {status?:number}).status !== 409) throw error;
        // The stored pending edit identifies the conflict without overwriting the reader's change.
      }
    }
    await jobs!.finish(job.id);
    events.emit(key);
  }

  function drain(key: string) {
    const queue = notices.get(key);
    if (busy.has(key) || !queue?.length) return;
    const job = queue[0];
    busy.add(key);
    void deliver(job, key).then(() => {
      queue.shift();
      if (!queue.length) notices.delete(key);
      known.delete(job.id);
      busy.delete(key);
      drain(key);
    }, () => {
      busy.delete(key);
      console.warn('[book-bot] retrying scan notice:', job.id);
      setTimeout(() => drain(key), 2000).unref();
    });
  }

  function ready(job: BookBotScanJob) {
    const key = sessionKey(job, job.session);
    const queue = notices.get(key) ?? [];
    queue.push(job);
    notices.set(key, queue);
    drain(key);
  }

  async function scan() {
    if (scanning) return;
    scanning = true;
    try {
      while (waiting.length) {
        const job = waiting[0];
        if (job.ok === null) {
          try {
            const result = await ocr!.recognizePage(job.folder, job.filename, job.page - 1, undefined,
              work => pageEdits!.write(job, job.revision, work), true);
            job.ok = result.source !== 'none';
          } catch { job.ok = false; }
        }
        await jobs!.completed(job.id, job.ok);
        waiting.shift();
        ready(job);
      }
    } catch {
      console.warn('[book-bot] retrying scan result save');
      setTimeout(() => void scan(), 2000).unref();
    } finally { scanning = false; }
  }
  function accept(job: BookBotScanJob) {
    if (known.has(job.id)) return;
    known.add(job.id);
    if (job.ok !== null) ready(job);
    else { waiting.push(job); void scan(); }
  }
  const restore = () => jobs.pending().then(rows => rows.forEach(accept)).catch(() => {
    setTimeout(restore, 2000).unref();
  });
  void restore();
  return {
    async enqueue(session: string, turn: string, page: number, revision: string, question: string) {
      const job = await jobs.enqueue(session, turn, page, revision, question);
      accept(job);
      return job.id;
    },
    drain,
    subscribe(key: string, listener: () => void) {
      events.on(key, listener);
      return () => { events.off(key, listener); };
    },
  };
}
