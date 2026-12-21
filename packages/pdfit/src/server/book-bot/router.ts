import { EventEmitter } from 'node:events';
import { Router } from 'express';
import {
  BOOK_BOT_EDITS, BOOK_BOT_ID, BOOK_BOT_PROGRESS_HEADER, BOOK_BOT_PROGRESS_VERSION, BOOK_BOT_SESSIONS, BOOK_BOT_TURNS, BOOK_BOT_STREAM_TYPE, lastBookBotUsage, parseBookBotBook, parseBookBotQuestion,
  type BookBotBook, type BookBotProgress, type BookBotSession, type BookBotStreamEvent, type BookBotTurn, type BookBotSessionPayload, type BookBotSessionsPayload,
} from '../../common/protocol/book-bot/index.js';
import { IdeaSourceError } from './ideas.js';
import { registerRobo } from './robo/router.js';
import { answerBookQuestion, initialBookBotUsage } from './answer.js';
import { createBotScanQueue, sessionKey } from './scanQueue.js';
import { openEventStream } from '../services/eventStream.js';
import { AiModelRequestError } from '../services/aiModelRequest.js';
import { hasBookBotControlText } from './answerText.js';
import type { BookBotLibraryOcrSearch, BookBotModelConfig, BookBotStore, BookBotStoredSession, BookBotStoredTurn, BookBotVectorSearch } from './types.js';
import type { searchDuckDuckGo } from './webSearch.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import { MAX_SSE_FRAME_LENGTH } from '../../common/protocol/server-sent-data.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { createBookBotLibraryTools, type BookBotLibraryServices } from './libraryTools.js';
import { bookBotImageFingerprint, prepareBookBotImages } from './images.js';
import type { BookBotToolActivity } from '../../common/protocol/book-bot/toolActivity.js';
import type { BookBotEditAsset } from './edits.js';
import { viewerOperationDefinition } from '../../common/protocol/book-bot/operation.js';

function isViewerCommand(turn: BookBotStoredTurn) {
  const change = turn.preparedEdit?.change;
  return change?.kind === 'operation' && viewerOperationDefinition(change.operation.domain, change.operation.action)?.scope === 'viewer';
}

export interface BookBotOptions {
  store: BookBotStore;
  resolveMcpTools?: () => Promise<import('./agent.js').BookBotMcpTools>;
  resolveModel: () => Promise<BookBotModelConfig | null>;
  searchBook?: BookBotVectorSearch;
  searchLibraryOcr?: BookBotLibraryOcrSearch;
  searchWeb?: typeof searchDuckDuckGo;
  getCachedPageText?: (book: BookBotBook, page: number) => Promise<string | null>;
  request?: typeof fetch;
  pageEdits?: PageEditCoordinator;
  library?: BookBotLibraryServices;
  onSessionChanged?: (book: BookBotBook) => void;
}

function publicTurn({ id, usage, question, answer, pageMap, imageNames, preparedEdit, editApplied, autoApply, tools, parts, scanNotice }: BookBotStoredTurn): BookBotTurn {
  const pending = autoApply && !editApplied;
  return { id, usage, question, answer: pending || hasBookBotControlText(answer) ? '' : answer, pageMap, imageNames, scanNotice,
    tools: editApplied ? tools?.map(t => t.status === 'prepared' ? { ...t, status: 'done' } : t) : tools,
    parts: pending ? parts?.filter(p => p.kind === 'tool') : editApplied ? parts?.map(p =>
      p.kind === 'tool' && p.status === 'prepared' ? { ...p, status: 'done' } : p) : parts,
    ...(preparedEdit && { edit: { change: preparedEdit.change, applied: editApplied === true, ...(pending && { savePending: true }),
      ...(preparedEdit.change.kind === 'operation' &&
        viewerOperationDefinition(preparedEdit.change.operation.domain, preparedEdit.change.operation.action)?.scope === 'viewer' &&
        { viewerRevision: preparedEdit.fileRevision }) } }) };
}

function publicSession({ id, title, createdAt, turns }: BookBotStoredSession): BookBotSession {
  return { id, title, createdAt, turns: turns.map(publicTurn) };
}

export function createBookBotRouter(options: BookBotOptions): Router {
  const { store, request = fetch, pageEdits } = options;
  const router = Router();
  const running = new Set<string>();
  const updates = new EventEmitter().setMaxListeners(0);
  const bookKey = ({ folder, filename }: BookBotBook) => JSON.stringify([folder, filename]);
  const changed = (book: BookBotBook, id: string) => {
    updates.emit(bookKey(book), id);
    options.onSessionChanged?.(book);
  };
  const scans = createBotScanQueue(options, running, changed);
  // Called under the book write lock. The durable turn ID makes a partial save retryable.
  async function applySaved(book: BookBotBook, session: BookBotStoredSession, turn: BookBotStoredTurn, asset?: BookBotEditAsset) {
    if (turn.editApplied) return;
    const editor = options.library?.edits;
    if (!editor || !store.markEditApplied || !turn.preparedEdit) throw new Error('Missing Bot edit service');
    if (!await editor.apply(book, turn.id, turn.preparedEdit, asset)) throw new PdfPageEditError('conflict');
    await store.markEditApplied(book, session.id, turn.id);
    turn.editApplied = true;
  }
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin) {
      const valid = URL.canParse(origin) && new URL(origin).host === req.get('host');
      if (!valid) { res.status(403).end(); return; }
    }
    next();
  });
  registerRobo(router, options);
  router.get('/updates', async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    const id = req.query.id;
    if (!book || book.driveFileId || (id !== undefined && (typeof id !== 'string' || !BOOK_BOT_ID.test(id)))) {
      res.sendStatus(400);
      return;
    }
    try {
      if (id && !await store.get(book, id)) { res.sendStatus(404); return; }
      if (res.destroyed) return;
      const stream = openEventStream(res, 'text/event-stream');
      const key = bookKey(book);
      const send = (sessionId: string) => {
        if (!id || id === sessionId) stream.write({ type: 'changed', id: sessionId });
      };
      updates.on(key, send);
      res.once('close', () => { updates.off(key, send); });
      stream.write({ type: 'changed' });
    } catch (error) { next(error); }
  });
  async function sessionPayload(book: BookBotBook, session: BookBotStoredSession | null): Promise<BookBotSessionPayload> {
    const context = await store.source(book);
    let usage = session ? lastBookBotUsage(session.turns) : undefined;
    // A replay without book data needs neither the model settings nor tokenization.
    if (context && !usage) {
      try {
        const model = await options.resolveModel();
        if (model) usage = await initialBookBotUsage(session, model);
      } catch { /* Saved replies remain readable when an estimate is unavailable. */ }
    }
    return { session: session && publicSession(session), context: context ?? undefined, usage };
  }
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
      res.json(await sessionPayload(book, session));
    } catch (error) { next(error); }
  });
  router.post(BOOK_BOT_SESSIONS, async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    const { id } = req.query;
    if (!book || book.driveFileId || typeof id !== 'string' || !BOOK_BOT_ID.test(id)) { res.status(400).end(); return; }
    try {
      const session = await store.create(book, id);
      if (!session) { res.status(404).end(); return; }
      changed(book, session.id);
      res.status(201).json(await sessionPayload(book, session));
    } catch (error) { next(error); }
  });
  router.post(BOOK_BOT_EDITS, async (req, res, next) => {
    const editor = options.library?.edits;
    if (!editor || !pageEdits || !store.markEditApplied) { res.sendStatus(501); return; }
    const book = parseBookBotBook(req.query);
    const { sessionId, turnId } = req.body ?? {};
    if (!book || book.driveFileId || typeof sessionId !== 'string' || !BOOK_BOT_ID.test(sessionId) ||
      typeof turnId !== 'string' || !BOOK_BOT_ID.test(turnId)) { res.sendStatus(400); return; }
    try {
      const id = turnId.toLowerCase();
      const session = await store.get(book, sessionId.toLowerCase());
      const turn = session?.turns.find((turn) => turn.id === id);
      if (!session || !turn?.preparedEdit) { res.sendStatus(404); return; }
      if (isViewerCommand(turn)) { res.sendStatus(409); return; }
      if (turn.editApplied) { res.sendStatus(204); return; }
      const edit = turn.preparedEdit;
      const asset = await editor.materialize?.(book, edit);
      const applied = await pageEdits.write(book, edit.fileRevision, async () => {
        const current = await store.get(book, session.id);
        const saved = current?.turns.find((turn) => turn.id === id);
        if (!current || !saved?.preparedEdit) return false;
        await applySaved(book, current, saved, asset);
        return true;
      });
      if (applied) changed(book, session.id);
      res.sendStatus(applied ? 204 : 409);
    } catch (error) {
      if (error instanceof PdfPageEditError && error.code === 'conflict' || (error as { status?: number }).status === 409) res.sendStatus(409);
      else next(error);
    }
  });
  router.post(BOOK_BOT_TURNS, async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    const input = parseBookBotQuestion(req.body);
    if (!book || book.driveFileId || !input) { res.status(400).end(); return; }
    const { sessionId, turnId, revision, question, language, images, currentPage } = input;
    const ideaPage = input.idea ? currentPage : undefined;
    const ocr = options.library?.ocr;
    if (ideaPage && !ocr) { res.status(422).end(); return; }
    const key = sessionKey(book, sessionId ?? turnId);
    if (running.has(key)) { res.status(409).end(); return; }
    running.add(key);
    const wantsStream = req.accepts(['json', BOOK_BOT_STREAM_TYPE]) === BOOK_BOT_STREAM_TYPE;
    let stream: ReturnType<typeof openEventStream<BookBotStreamEvent>> | undefined;
    const progressVersion = req.get(BOOK_BOT_PROGRESS_HEADER);
    const transcript = progressVersion === BOOK_BOT_PROGRESS_VERSION;
    const reportProgress = progressVersion === '1' || progressVersion === '2' || progressVersion === '3' || progressVersion === '4' || transcript
      ? (progress: BookBotProgress) => {
        if (progress.phase === 'queued' && progressVersion === '1') return;
        const phase = (progressVersion === '1' || progressVersion === '2') && (progress.phase === 'analyzing' || progress.phase === 'loadingPages')
          ? { phase: 'preparing' as const } : progress;
        stream?.write({ type: 'progress', ...phase });
      }
      : undefined;
    const succeed = (session: BookBotStoredSession, turn: BookBotTurn) => {
      if (wantsStream && !res.destroyed) {
        stream ??= openEventStream(res, BOOK_BOT_STREAM_TYPE);
        const { id, title, createdAt, turns } = session;
        const receipt = { type: 'saved', session: { id, title, createdAt }, turn: transcript ? turn : { ...turn, parts: undefined }, revision: turns.length } as const;
        stream.write(receipt.turn.parts && `data: ${JSON.stringify(receipt)}`.length > MAX_SSE_FRAME_LENGTH
          ? { ...receipt, turn: { ...turn, parts: undefined }, partsDeferred: true }
          : receipt);
      } else if (!res.destroyed) res.json({ session: publicSession(session) } satisfies BookBotSessionPayload);
    };
    const fail = (status: 409 | 422 | 500 | 502) => {
      if (stream) stream.write({ type: 'error', status });
      else if (!res.destroyed) res.status(status).end();
    };
    try {
      let fileRevision = req.get(PDF_PAGE_REVISION_HEADER);
      if (pageEdits) await pageEdits.write(book, fileRevision, async () => undefined);
      const existing = await store.get(book, sessionId ?? turnId);
      const replay = existing?.turns.find((turn) => turn.id === turnId);
      const imageFingerprint = bookBotImageFingerprint(images);
      if (existing && replay) {
        if (replay.question !== question || replay.imageFingerprint !== imageFingerprint || replay.ideaPage !== ideaPage) { res.status(409).end(); return; }
        if (hasBookBotControlText(replay.answer)) { fail(502); return; }
        if (replay.autoApply && !replay.editApplied && replay.preparedEdit && pageEdits) {
          const asset = await options.library?.edits?.materialize?.(book, replay.preparedEdit);
          await pageEdits.write(book, replay.preparedEdit.fileRevision, async () => {
            const current = await store.get(book, existing.id);
            const saved = current?.turns.find(t => t.id === turnId);
            if (!current || !saved) throw new PdfPageEditError('conflict');
            await applySaved(book, current, saved, asset);
            replay.editApplied = true;
          });
          changed(book, existing.id);
        }
        succeed(existing, publicTurn(replay));
        return;
      }
      if (sessionId && !existing) { res.status(404).end(); return; }
      if ((existing?.turns.length ?? 0) !== revision) { res.status(409).end(); return; }
      const model = await options.resolveModel();
      if (!model) { res.status(503).end(); return; }
      if (!fileRevision && options.library?.edits) fileRevision = await pageEdits?.version(book);
      const source = await store.source(book);
      if (!source) { res.status(404).end(); return; }
      const attachments = images?.length ? await prepareBookBotImages(images).catch(() => null) : undefined;
      if (attachments === null) { res.status(400).end(); return; }
      let targetSession = sessionId ?? existing?.id ?? null;
      const scanRevision = fileRevision;
      const requestScan = scans && scanRevision ? async (page: number) => {
        if (!targetSession) {
          const session = await store.create(book, turnId);
          if (!session) throw new Error('Missing scan session');
          targetSession = session.id;
          changed(book, session.id);
        }
        return scans.enqueue(targetSession, turnId, page, scanRevision, question, language);
      } : undefined;
      const libraryTools = !input.idea && options.library ? createBookBotLibraryTools({ ...options.library, requestScan }, store, book, source.title, question,
        source.outline, pageEdits ? fileRevision : undefined, input.embeddedOutline,
        { viewer: input.viewer, selectedText: input.selectedText, images }) : undefined;
      if (wantsStream && !res.destroyed) stream = openEventStream(res, BOOK_BOT_STREAM_TYPE);
      reportProgress?.({ phase: 'preparing' });
      const tools: BookBotToolActivity[] = [];
      const result = await answerBookQuestion({
        model, book, source: { ...source, outline: source.outline ?? input.embeddedOutline ?? null },
        store, question, language, currentPage, images: attachments, libraryTools, turns: existing?.turns ?? [], historySummary: existing?.historySummary ?? null, request,
        mcpTools: input.idea ? undefined : await options.resolveMcpTools?.().catch(() => undefined),
        searchBook: options.searchBook,
        searchLibraryOcr: options.searchLibraryOcr,
        searchWeb: options.searchWeb,
        idea: ideaPage && ocr ? {
          page: ideaPage,
          count: () => ocr.pdfPageCount(book.folder, book.filename),
          read: page => ocr.readReferencePage(book.folder, book.filename, page - 1),
        } : undefined,
        pageText: (page) => options.getCachedPageText?.(book, page) ?? Promise.resolve(null),
        onAnswerDelta: stream && !transcript ? (text) => stream?.write({ type: 'delta', text }) : undefined,
        onPart: transcript ? (part) => stream?.write({ type: 'part', part }) : undefined,
        onProgress: stream && reportProgress,
        onToolActivity: (event) => {
          if (event.status !== 'running') tools.push(event);
          if (progressVersion === '4') stream?.write({ type: 'tool', ...event });
        },
        onToolFailure: (step, tool, reason) => console.warn('[book-bot] tool failed:', { turnId, step, tool, reason }),
      }).catch((error: unknown) => {
        if (error instanceof IdeaSourceError) { fail(422); return null; }
        console.warn('[book-bot] generation failed:', {
          turnId, name: error instanceof Error ? error.name : 'unknown',
          code: error instanceof Error && 'code' in error ? error.code : undefined,
          ...(error instanceof AiModelRequestError && { backend: error.backend, httpStatus: error.httpStatus }),
        });
        fail(502);
        return null;
      });
      if (!result) return;
      reportProgress?.({ phase: 'saving' });
      // A closed browser connection may be retried by turn ID. Finish saving upstream success.
      const turn: BookBotStoredTurn = { id: turnId, question, usage: result.usage, answer: result.answer, imageNames: images?.length ? images.map(({ name }) => name) : undefined,
        imageFingerprint, ideaPage, preparedEdit: libraryTools?.preparedEdit, autoApply: libraryTools?.preparedEdit ? true : undefined,
        tools: tools.length ? tools : undefined, parts: result.parts };
      if (isViewerCommand(turn)) turn.autoApply = undefined;
      const asset = turn.preparedEdit && await options.library?.edits?.materialize?.(book, turn.preparedEdit);
      const save = async () => {
        const session = await store.saveTurn(book, targetSession, revision,
          { ...turn, outlineKeys: result.outlineKeys, addedPages: result.addedPages }, result.title, result.historySummary);
        if (!session) return null;
        try {
          if (turn.preparedEdit && turn.autoApply) {
            const saved = session.turns.find(t => t.id === turnId)!;
            await applySaved(book, session, saved, asset);
            turn.editApplied = saved.editApplied;
          }
          return session;
        } finally {
          changed(book, session.id);
        }
      };
      const session = await (pageEdits ? pageEdits.write(book, fileRevision, save) : save());
      if (!session) { fail(409); return; }
      succeed(session, publicTurn(turn));
    } catch (error) {
      if (error instanceof PdfPageEditError && error.code === 'conflict' || (error as { status?: number }).status === 409) fail(409);
      else if (stream) {
        console.error('[book-bot] turn save failed:', error instanceof Error ? error.name : 'unknown');
        fail(500);
      } else next(error);
    } finally {
      stream?.close();
      running.delete(key);
      scans?.drain(key);
    }
  });
  return router;
}
