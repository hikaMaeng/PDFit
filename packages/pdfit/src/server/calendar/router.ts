import { Router, type RequestHandler, type Request, type Response } from 'express';
import { calendarRoutes as routes, isBook, isBoundary, isPlan, isReport, pageNumber, validDate, validId, type ReadingBook } from '../../common/protocol/calendar/index.js';
import { assignmentDate } from '../../common/protocol/calendar/schedule.js';
import { isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import type { ReaderCatalog } from '../postgres/readerCatalog.js';
import type { OcrService } from '../ocr/ocrService.js';

function run(handle: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => { void handle(req, res).catch(next); };
}

export function createCalendarRouter(catalog: ReaderCatalog, ocr: OcrService) {
  const router = Router();
  const store = catalog.calendar;
  async function count(book: ReadingBook) {
    if (book.source) return store.externalCount(book.source);
    if (!isLibraryFolderPath(book.folder) || /[/\\]/.test(book.filename) || !/\.pdf$/i.test(book.filename)
      || !await catalog.book(book)) return;
    return ocr.pdfPageCount(book.folder, book.filename);
  }
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router[routes.month.method](routes.month.path, run(async (req, res) => {
    const first = req.query.first;
    if (!validDate(first) || !first.endsWith('-01')) return res.sendStatus(400);
    const zone = req.query.zone ?? 'UTC';
    if (typeof zone !== 'string' || zone.length > 100) return res.sendStatus(400);
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); }
    catch { return res.sendStatus(400); }
    res.json(await store.month(first, zone));
  }));
  router[routes.books.method](routes.books.path, run(async (req, res) => {
    const q = req.query.q;
    if (typeof q !== 'string' || q.length > 2048) return res.sendStatus(400);
    res.json(await store.books(q));
  }));
  router[routes.report.method](routes.report.path, run(async (req, res) => {
    if (!isReport(req.body)) return res.sendStatus(400);
    await store.report(req.body);
    res.sendStatus(204);
  }));
  router[routes.merge.method](routes.merge.path, run(async (req, res) => {
    const { date, boundary, undo } = req.body ?? {};
    if (!validDate(date) || !isBoundary(boundary) || typeof undo !== 'boolean') return res.sendStatus(400);
    res.sendStatus(await store.merge(date, boundary, undo) ? 204 : 409);
  }));
  router[routes.count.method](routes.count.path, run(async (req, res) => {
    if (!isBook(req.body)) return res.sendStatus(400);
    const total = await count(req.body);
    if (!pageNumber(total)) return res.sendStatus(404);
    res.json(total);
  }));
  router[routes.save.method](routes.save.path, run(async (req, res) => {
    const { id } = req.body ?? {};
    if (!isPlan(req.body) || (id !== undefined && !validId(id))) return res.sendStatus(400);
    const plan = req.body;
    const end = assignmentDate(plan, Math.ceil(plan.total / plan.daily) - 1);
    if (!end) return res.sendStatus(400);
    if (await count(plan.book) !== plan.total) return res.sendStatus(409);
    res.sendStatus(await store.save(plan, end, id) ? 204 : 404);
  }));
  router[routes.remove.method](routes.remove.path, run(async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(400);
    await store.remove(req.params.id);
    res.sendStatus(204);
  }));
  return router;
}
