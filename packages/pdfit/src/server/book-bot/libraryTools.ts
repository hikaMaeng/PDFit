import { BOOK_COMMENT_ID, isBookCommentReferencePage } from '../../common/protocol/book-comments/index.js';
import { bookIndexDestination, bookIndexTermKey, type BookIndexStore } from '../../common/protocol/book-index/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import { parseBookBotEdit } from '../../common/protocol/book-bot/edit.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { matchSavedOutline } from './outlineOcr.js';
import type { BookmarkRecord } from '../../common/protocol/bookmarks/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { Yes24PublicBook } from '../services/tagSuggestion.js';
import type { BookBotEdits, PreparedBookBotEdit } from './edits.js';
import type { BookBotStore } from './types.js';

const page = { type: 'integer', minimum: 1, description: 'The 1-based PDF viewer page, independent of the printed page number.' };
const offset = { type: 'integer', minimum: 0, description: 'Offset returned by the previous result; starts at zero.' };
const term = { type: 'string', maxLength: 250 };
const string = { type: 'string' };

function tool(name: string, description: string, properties: Record<string, object> = {}, required: string[] = []) {
  return { type: 'function', function: { name, description,
    parameters: { type: 'object', properties, required, additionalProperties: false } } };
}

const pageOcrTool = tool('get_page_ocr', 'Read the existing OCR scan result of a PDF page. Does not start a scan. Follow nextOffset for more text.', { page, offset }, ['page']);
const clipListTool = tool('list_book_clips', 'List saved clips in the open book with their IDs, PDF pages, OCR status and whether a reader comment exists.', { page, offset });
const clipTool = tool('get_book_clip', 'Read saved OCR text and the reader comment of one clip. Use an ID from list_book_clips. Follow each nextOffset for more text.',
  { id: { type: 'string', format: 'uuid' }, ocrOffset: offset, commentOffset: offset }, ['id']);
const pdfTool = tool('get_pdf_info', 'Inspect the open PDF: path in the PDFit server, byte size, page count, first-page dimensions in points, and sampled text layers and images. Sampling cannot establish how every page was made.');
const yes24Tool = tool('lookup_yes24_book', 'Look up a book on YES24 only when the reader asks for bookstore information. Defaults to the open book. Provide another title or ISBN only if the latest question contains it.',
  { title: { type: 'string', maxLength: 250 }, isbn: { type: 'string', pattern: '^97[89][0-9]{10}$' } });
const indexTool = tool('get_book_index', 'Read the open book’s stored index and its printed-to-PDF mapping. Filter by term or page through entries using nextOffset.', { term, offset });
const alignOutline = tool('align_outline_pages_from_ocr', 'When the reader asks to update table-of-contents page numbers using saved OCR, call this once with no arguments. Checks all indexed pages against the existing outline and prepares an edit for the reader to review. Preserves unresolved rows.');

const edits = {
  comment: tool('add_page_comment', 'Prepare a new reader comment for one PDF page. The reader must apply the displayed change before it is saved.',
    { page, body: string }, ['page', 'body']),
  outline: tool('edit_book_outline', 'Prepare the complete replacement table of contents. Copy every unchanged row, preserve hierarchy and positions, and use [] only if requested to remove the outline.', {
    entries: { type: 'array', items: { type: 'object', properties: { key: string, title: string, depth: { type: 'integer' }, page: { type: ['integer', 'null'] } },
      required: ['key', 'title', 'depth', 'page'], additionalProperties: false } },
  }, ['entries']),
  index: tool('edit_book_index', 'Prepare an index entry insertion, update or deletion. Use printed page numbers; use null to delete the term. firstPdfPage is optional only when creating a new index.',
    { term, pages: { type: ['array', 'null'], items: { type: 'integer', minimum: 1 } }, firstPdfPage: page }, ['term', 'pages']),
  ocr: tool('edit_page_ocr', 'Prepare a saved page OCR correction. Read get_page_ocr first. Supply a unique verbatim match for a targeted replacement. Omit match only when the entire OCR text should be replaced.',
    { page, text: string, match: string }, ['page', 'text']),
} as const;

export type BookBotLibraryServices = {
  ocr?: OcrService;
  getClip?: (id: string) => Promise<BookmarkRecord | null>;
  getPdfFile?: (book: BookBotBook) => Promise<{ path: string; sizeBytes: number }>;
  lookupYes24?: (title: string, options?: { isbn?: string }) => Promise<Yes24PublicBook>;
  index?: BookIndexStore;
  edits?: BookBotEdits;
};

function section(text: string | null, start: number, limit = 2_000) {
  if (text === null) return { text, nextOffset: null };
  const characters = Array.from(text);
  return { text: characters.slice(start, start + limit).join(''), nextOffset: characters.length > start + limit ? start + limit : null };
}

function validOffset(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_600);
}

export function createBookBotLibraryTools(services: BookBotLibraryServices, store: BookBotStore, book: BookBotBook, currentTitle: string,
  question: string, storedOutline: unknown, fileRevision?: string) {
  const { ocr, getClip, getPdfFile, lookupYes24, index, edits: editor } = services;
  const editTools = fileRevision && editor && store.markEditApplied
    ? Object.entries(edits).filter(([kind]) => editor.supports[kind as keyof typeof edits]) : [];
  const outline = editTools.some(([kind]) => kind === 'outline') && parseBookOutlineEntries(storedOutline);
  const tools = [
    ...(ocr ? [pageOcrTool] : []), ...(store.listClips ? [clipListTool] : []), ...(getClip ? [clipTool] : []),
    ...(ocr && getPdfFile ? [pdfTool] : []), ...(lookupYes24 ? [yes24Tool] : []), ...(index ? [indexTool] : []),
    ...editTools.map(([, definition]) => definition),
    ...(outline ? [alignOutline] : []),
  ];
  let preparedEdit: PreparedBookBotEdit | undefined;
  let pageTotal: Promise<number> | undefined;
  const pageCount = () => pageTotal ??= ocr!.pdfPageCount(book.folder, book.filename);
  const latestQuestion = question.normalize('NFKC').toLowerCase();
  const invalid = { error: 'invalid_arguments' };
  const getOcr = (page: number) => ocr!.getCachedPage(book.folder, book.filename, page - 1);
  return {
    tools,
    get preparedEdit() { return preparedEdit; },
    discardEdit() { preparedEdit = undefined; },
    async invoke(name: string, args: Record<string, unknown> | null) {
      const definition = tools.find((entry) => entry.function.name === name);
      if (!definition) return null;
      if (!args || Object.keys(args).some((key) => !Object.hasOwn(definition.function.parameters.properties, key))) return invalid;
      if (name === alignOutline.function.name && outline && editor && fileRevision) {
        if (preparedEdit) return { error: 'only_one_edit_per_turn' };
        try {
          const { entries, matched, scanned } = await matchSavedOutline(book, outline, await pageCount(), store);
          const changed = entries.filter((entry, i) => entry.page !== outline[i].page).length;
          const summary = { scannedPages: scanned, outlineRows: entries.length, matched, changed, unresolved: entries.length - matched };
          if (!changed) return { status: 'no_changes', ...summary };
          preparedEdit = await editor.prepare(book, { kind: 'outline', entries }, fileRevision, storedOutline, pageCount, getOcr) ?? undefined;
          return preparedEdit ? { status: 'ready_for_reader_to_apply', ...summary } : { error: 'invalid_change_or_source_missing' };
        } catch { return { error: 'source_unavailable' }; }
      }
      const editKind = editTools.find(([, entry]) => entry.function.name === name)?.[0];
      if (editKind && editor && fileRevision) {
        if (preparedEdit) return { error: 'only_one_edit_per_turn' };
        const change = parseBookBotEdit({ ...args, kind: editKind });
        if (!change) return invalid;
        try {
          preparedEdit = await editor.prepare(book, change, fileRevision, storedOutline, pageCount, getOcr) ?? undefined;
          return preparedEdit ? { status: 'ready_for_reader_to_apply', kind: change.kind } : { error: 'invalid_change_or_source_missing' };
        } catch { return { error: 'source_unavailable' }; }
      }
      try {
        switch (name) {
          case pageOcrTool.function.name: {
            if (!isBookCommentReferencePage(args.page) || !validOffset(args.offset)) return invalid;
            const result = await getOcr(args.page);
            if (result) return { page: args.page, source: result.source, edited: !!result.edited, ...section(result.text, args.offset ?? 0) };
            const [indexed] = await store.pages(book, [{ first: args.page, last: args.page }]);
            return indexed ? { page: args.page, source: 'ocr-search-index', ...section(indexed.text, args.offset ?? 0) }
              : { page: args.page, status: 'no_saved_ocr' };
          }
          case clipListTool.function.name: {
            if ((args.page !== undefined && !isBookCommentReferencePage(args.page)) || !validOffset(args.offset)) return invalid;
            const start = args.offset ?? 0;
            const slice = await store.listClips!(book, args.page ?? null, start, 11);
            return { clips: slice.slice(0, 10), nextOffset: slice.length > 10 ? start + 10 : null };
          }
          case clipTool.function.name: {
            if (typeof args.id !== 'string' || !BOOK_COMMENT_ID.test(args.id) || !validOffset(args.ocrOffset) || !validOffset(args.commentOffset)) return invalid;
            const clip = await getClip!(args.id);
            if (!clip || clip.folder !== book.folder || clip.filename !== book.filename) return { error: 'clip_not_found' };
            return { id: clip.id, page: clip.pageDeleted ? null : clip.pageIndex + 1, ocrStatus: clip.ocr?.status ?? null,
              ocrSource: clip.ocr?.source ?? null, ocr: section(clip.ocr?.text ?? null, args.ocrOffset ?? 0, 1_400),
              comment: section(clip.comment, args.commentOffset ?? 0, 1_400) };
          }
          case pdfTool.function.name: {
            const file = await getPdfFile!(book);
            const inspection = await ocr!.inspectPdf(book.folder, book.filename);
            pageTotal = Promise.resolve(inspection.pageCount);
            return { ...file, ...inspection };
          }
          case yes24Tool.function.name: {
            const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : currentTitle;
            if (!title || title.length > 250 || title.includes('\0') || (args.title !== undefined && (typeof args.title !== 'string' ||
              (title !== currentTitle && !latestQuestion.includes(title.normalize('NFKC').toLowerCase())))) ||
              (args.isbn !== undefined && (typeof args.isbn !== 'string' || !/^97[89]\d{10}$/.test(args.isbn) || !latestQuestion.includes(args.isbn)))) return invalid;
            const result = await lookupYes24!(title, args.isbn ? { isbn: args.isbn } : undefined);
            return { ...result, url: `https://www.yes24.com/product/goods/${result.itemId}`,
              description: result.description?.slice(0, 1_200), tableOfContents: result.tableOfContents?.slice(0, 2_300) };
          }
          case indexTool.function.name: {
            if ((args.term !== undefined && (typeof args.term !== 'string' || args.term.length > 250)) || !validOffset(args.offset)) return invalid;
            const result = await index!.read(book);
            if (!result) return { status: 'no_saved_index' };
            const filter = bookIndexTermKey(args.term ?? '');
            const entries = result.index.entries.filter(({ term }) => !filter || bookIndexTermKey(term).includes(filter));
            const start = args.offset ?? 0;
            const { firstPdfPage, pageMap } = result.index;
            const chunk = entries.slice(start, start + 5).map(({ term, pages }) => ({
              term, pages, ...(pageMap && { pdfPages: pages.map((page) => bookIndexDestination(page, firstPdfPage, pageMap)) }),
            }));
            return { firstPdfPage, entries: chunk, nextOffset: entries.length > start + 5 ? start + 5 : null };
          }
        }
      } catch (error) {
        return { error: (error as { status?: number }).status === 404 ? 'not_found' : 'source_unavailable' };
      }
      return null;
    },
  };
}

export type BookBotLibraryTools = ReturnType<typeof createBookBotLibraryTools>;
