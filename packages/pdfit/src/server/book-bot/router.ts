import { Router } from 'express';
import {
  BOOK_BOT_ID, BOOK_BOT_PROGRESS_HEADER, BOOK_BOT_PROGRESS_VERSION, BOOK_BOT_SESSIONS, BOOK_BOT_TURNS, BOOK_BOT_STREAM_TYPE, parseBookBotBook, parseBookBotQuestion,
  type BookBotBook, type BookBotProgress, type BookBotSession, type BookBotStreamEvent, type BookBotTurn, type BookBotSessionPayload, type BookBotSessionsPayload,
} from '../../common/protocol/book-bot/index.js';
import { answerBookQuestion } from './answer.js';
import { openEventStream } from '../services/eventStream.js';
import { hasBookBotControlText } from './answerText.js';
import type { BookBotModelConfig, BookBotStore, BookBotStoredSession, BookBotVectorSearch } from './types.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';

export interface BookBotOptions {
  store: BookBotStore;
  resolveModel: () => Promise<BookBotModelConfig | null>;
  searchBook?: BookBotVectorSearch;
  getCachedPageText?: (book: BookBotBook, page: number) => Promise<string | null>;
  request?: typeof fetch;
  pageEdits?: PageEditCoordinator;
}

function publicSession({ id, title, createdAt, turns }: BookBotStoredSession): BookBotSession {
  return { id, title, createdAt, turns: turns.map(({ id, question, answer, pageMap }) => ({
    id, question, answer: hasBookBotControlText(answer) ? '' : answer, pageMap,
  })) };
}

export function createBookBotRouter(options: BookBotOptions): Router {
  const { store, request = fetch, pageEdits } = options;
  const router = Router();
  const running = new Set<string>();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin) {
      const valid = URL.canParse(origin) && new URL(origin).host === req.get('host');
      if (!valid) { res.status(403).end(); return; }
    }
    next();
  });
  router.get(BOOK_BOT_SESSIONS, async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    if (!book || book.driveFileId) { res.status(400).end(); return; }
    try {
      await pageEdits?.ready(book);
      const id = req.query.id;
      if (id === undefined) {
        res.json({ sessions: await store.list(book) } satisfies BookBotSessionsPayload);
        return;
      }
      if (typeof id !== 'string' || (id !== 'latest' && !BOOK_BOT_ID.test(id))) { res.status(400).end(); return; }
      const session = await store.get(book, id === 'latest' ? undefined : id);
      if (!session && id !== 'latest') { res.status(404).end(); return; }
      const context = await store.source(book);
      res.json({ session: session && publicSession(session), context: context ?? undefined } satisfies BookBotSessionPayload);
    } catch (error) { next(error); }
  });
  router.post(BOOK_BOT_SESSIONS, async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    const { id } = req.query;
    if (!book || book.driveFileId || typeof id !== 'string' || !BOOK_BOT_ID.test(id)) { res.status(400).end(); return; }
    try {
      const session = await store.create(book, id);
      if (!session) { res.status(404).end(); return; }
      const context = await store.source(book);
      res.status(201).json({ session: publicSession(session), context: context ?? undefined } satisfies BookBotSessionPayload);
    } catch (error) { next(error); }
  });
  router.post(BOOK_BOT_TURNS, async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    const input = parseBookBotQuestion(req.body);
    if (!book || book.driveFileId || !input) { res.status(400).end(); return; }
    const { sessionId, turnId, revision, question } = input;
    const key = JSON.stringify([book.folder, book.filename, sessionId ?? turnId]);
    if (running.has(key)) { res.status(409).end(); return; }
    running.add(key);
    const wantsStream = req.accepts(['json', BOOK_BOT_STREAM_TYPE]) === BOOK_BOT_STREAM_TYPE;
    let stream: ReturnType<typeof openEventStream<BookBotStreamEvent>> | undefined;
    const progressVersion = req.get(BOOK_BOT_PROGRESS_HEADER);
    const reportProgress = progressVersion === '1' || progressVersion === '2' || progressVersion === BOOK_BOT_PROGRESS_VERSION
      ? (progress: BookBotProgress) => {
        if (progress.phase === 'queued' && progressVersion === '1') return;
        const phase = progressVersion !== BOOK_BOT_PROGRESS_VERSION && (progress.phase === 'analyzing' || progress.phase === 'loadingPages')
          ? { phase: 'preparing' as const } : progress;
        stream?.write({ type: 'progress', ...phase });
      }
      : undefined;
    const succeed = (session: BookBotStoredSession, turn: BookBotTurn) => {
      if (wantsStream && !res.destroyed) {
        stream ??= openEventStream(res, BOOK_BOT_STREAM_TYPE);
        const { id, title, createdAt, turns } = session;
        stream.write({ type: 'saved', session: { id, title, createdAt }, turn, revision: turns.length });
      } else if (!res.destroyed) res.json({ session: publicSession(session) } satisfies BookBotSessionPayload);
    };
    const fail = (status: 409 | 500 | 502) => {
      if (stream) stream.write({ type: 'error', status });
      else if (!res.destroyed) res.status(status).end();
    };
    try {
      const fileRevision = req.get(PDF_PAGE_REVISION_HEADER);
      if (pageEdits) await pageEdits.write(book, fileRevision, async () => undefined);
      const existing = await store.get(book, sessionId ?? turnId);
      const replay = existing?.turns.find((turn) => turn.id === turnId);
      if (existing && replay) {
        if (replay.question !== question) { res.status(409).end(); return; }
        if (hasBookBotControlText(replay.answer)) { fail(502); return; }
        succeed(existing, { id: replay.id, question: replay.question, answer: replay.answer, pageMap: replay.pageMap });
        return;
      }
      if (sessionId && !existing) { res.status(404).end(); return; }
      if ((existing?.turns.length ?? 0) !== revision) { res.status(409).end(); return; }
      const model = await options.resolveModel();
      if (!model) { res.status(503).end(); return; }
      const source = await store.source(book);
      if (!source) { res.status(404).end(); return; }
      if (wantsStream && !res.destroyed) stream = openEventStream(res, BOOK_BOT_STREAM_TYPE);
      reportProgress?.({ phase: 'preparing' });
      const result = await answerBookQuestion({
        model, book, source: { ...source, outline: source.outline ?? input.embeddedOutline ?? null },
        store, question, turns: existing?.turns ?? [], historySummary: existing?.historySummary ?? null, request,
        searchBook: options.searchBook,
        pageText: (page) => options.getCachedPageText?.(book, page) ?? Promise.resolve(null),
        onAnswerDelta: stream && ((text) => stream?.write({ type: 'delta', text })),
        onProgress: stream && reportProgress,
      }).catch((error: unknown) => {
        console.warn('[book-bot] generation failed:', error instanceof Error ? error.name : 'unknown',
          error instanceof Error && 'code' in error ? error.code : '');
        return null;
      });
      if (!result) { fail(502); return; }
      reportProgress?.({ phase: 'saving' });
      // A closed browser connection may be retried by turn ID. Finish saving upstream success.
      const turn = { id: turnId, question, answer: result.answer };
      const save = () => store.saveTurn(book, sessionId, revision,
        { ...turn, outlineKeys: result.outlineKeys, addedPages: result.addedPages }, result.title, result.historySummary);
      const session = await (pageEdits ? pageEdits.write(book, fileRevision, save) : save());
      if (!session) { fail(409); return; }
      succeed(session, turn);
    } catch (error) {
      if (error instanceof PdfPageEditError && error.code === 'conflict') fail(409);
      else if (stream) {
        console.error('[book-bot] turn save failed:', error instanceof Error ? error.name : 'unknown');
        fail(500);
      } else next(error);
    } finally {
      stream?.close();
      running.delete(key);
    }
  });
  return router;
}
