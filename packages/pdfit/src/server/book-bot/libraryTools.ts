import { BOOK_COMMENT_ID, isBookCommentReferencePage } from '../../common/protocol/book-comments/index.js';
import { bookIndexDestination, bookIndexTermKey, type BookIndexStore } from '../../common/protocol/book-index/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import { parseBookBotEdit } from '../../common/protocol/book-bot/edit.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { MAX_OUTLINE_TEXT_LENGTH, parseOutlineText } from '../../common/outlines/bookstoreOutline.js';
import { matchSavedOutline, numberOutlineTitlesFromOcr } from './outlineOcr.js';
import { INDEX_OCR_TEXT_LIMIT, parseOcrIndex } from '../../common/protocol/book-index/parseOcrIndex.js';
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
const scanTool = tool('scan_page_ocr', 'Request a fresh viewer OCR scan of one PDF page, even if already scanned. Returns a receipt immediately. This chat receives a completion or failure message later. Do not poll or repeat the request.', { page }, ['page']);
const imageTool = tool('read_pdf_page_image', 'See the actual PDF page as a high-resolution image in the next model round, including diagrams, layout and typography.', { page }, ['page']);
const importIndex = tool('import_book_index_from_ocr', 'Create or extend the subject index (찾아보기) using the viewer OCR-text importer. Supply PDF pages containing the printed index, in order, or actual pasted OCR text. Printed references are preserved. Use get_book_index and edit_book_index for later corrections.',
  { pdfPages: { type: 'array', items: page, uniqueItems: true }, text: string, firstPdfPage: page });
const setIndexOrigin = tool('set_book_index_first_page', 'Change the PDF destination of printed page 1 for the saved subject index, using the same offset editor as the viewer.', { firstPdfPage: page }, ['firstPdfPage']);
const clipListTool = tool('list_book_clips', 'List saved clips in the open book with their IDs, PDF pages, OCR status and whether a reader comment exists.', { page, offset });
const clipTool = tool('get_book_clip', 'Read saved OCR text and the reader comment of one clip. Use an ID from list_book_clips. Follow each nextOffset for more text.',
  { id: { type: 'string', format: 'uuid' }, ocrOffset: offset, commentOffset: offset }, ['id']);
const pdfTool = tool('get_pdf_info', 'Inspect the open PDF: path in the PDFit server, byte size, page count, first-page dimensions in points, and sampled text layers and images. Sampling cannot establish how every page was made.');
const yes24Tool = tool('lookup_yes24_book', 'Look up a book on YES24 only when the reader asks for bookstore information. Defaults to the open book. Provide another title or ISBN only if the latest question contains it.',
  { title: { type: 'string', maxLength: 250 }, isbn: { type: 'string', pattern: '^97[89][0-9]{10}$' } });
const indexTool = tool('get_book_index', 'Read the open book’s stored index and its printed-to-PDF mapping. Filter by term or page through entries using nextOffset.', { term, offset });
const alignOutline = tool('align_outline_pages_from_ocr', 'When the reader asks to update table-of-contents page numbers using saved OCR, call this once with no arguments. Checks all indexed pages against the existing outline and queues matching page links for automatic saving. Preserves unresolved rows.');
const numberOutline = tool('number_outline_titles_from_ocr', 'Restore chapter and section number prefixes in existing table-of-contents titles from saved OCR. Use for missing heading numbers such as 7. and 7.1. Preserves PDF page links, hierarchy, and headings without unambiguous evidence. Supply rootKey to limit the edit to a specific heading and its descendants. Omit it only for the entire table of contents.', { rootKey: string });
const generateOutline = tool('regenerate_book_outline', 'Run the same Regenerate action as the Contents popup. Read the embedded PDF outline first and try the YES24 fallback if needed. Save only when it has a usable PDF page link. Use when the reader asks to regenerate the outline.');
const importOutline = tool('build_book_outline_from_text', 'Run Build from text (원문으로 만들기) for the table of contents. Provide either the supplied original contents text or the ordered PDF page numbers that contain it in saved OCR. Replaces the outline and tries to match the entries to PDF pages.',
  { text: string, pdfPages: { type: 'array', items: page, uniqueItems: true } });
const deleteOutline = tool('delete_book_outline', 'Delete the book’s entire table of contents and keep it deleted across reloads. Use only when the reader explicitly asks to remove the entire outline.');
const outlineRowProperties = { key: string, title: string, depth: { type: 'integer' }, page: { type: ['integer', 'null'] } };

const edits = {
  comment: tool('add_page_comment', 'Add a reader comment to one PDF page. The server saves it with the reply.',
    { page, body: string }, ['page', 'body']),
  outline: tool('edit_book_outline', 'Edit table-of-contents titles (including heading number prefixes), PDF page links or nesting levels. Supply updates with each existing key and only the fields to change. Supply complete entries instead only to add, remove or reorder rows, or replace the outline.', {
    updates: { type: 'array', items: { type: 'object', properties: outlineRowProperties, required: ['key'], additionalProperties: false } },
    entries: { type: 'array', items: { type: 'object', properties: outlineRowProperties,
      required: ['key', 'title', 'depth', 'page'], additionalProperties: false } },
  }),
  index: tool('edit_book_index', 'Correct subject-index data: add a term, change printed page numbers, rename previousTerm to term, or delete a term with pages=null.',
    { term, previousTerm: term, pages: { type: ['array', 'null'], items: { type: 'integer', minimum: 1 } }, firstPdfPage: page }, ['term', 'pages']),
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
  requestScan?: (page: number) => Promise<string>;
};

function section(text: string | null, start: number, limit = 2_000) {
  if (text === null) return { text, nextOffset: null };
  const characters = Array.from(text);
  return { text: characters.slice(start, start + limit).join(''), nextOffset: characters.length > start + limit ? start + limit : null };
}

function validOffset(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_600);
}

function updateOutlineEntries(outline: NonNullable<ReturnType<typeof parseBookOutlineEntries>>, updates: unknown) {
  if (!Array.isArray(updates) || !updates.length || updates.length > outline.length) return null;
  const byKey = new Map<string, Record<string, unknown>>();
  const known = new Set(outline.map(({ key }) => key));
  for (const row of updates) {
    if (!row || typeof row !== 'object' || !known.has(row.key) || byKey.has(row.key) || Object.keys(row).length < 2 ||
      Object.keys(row).some((key) => !Object.hasOwn(outlineRowProperties, key))) return null;
    byKey.set(row.key, row);
  }
  return outline.map((row) => ({ ...row, ...byKey.get(row.key) }));
}

export function createBookBotLibraryTools(services: BookBotLibraryServices, store: BookBotStore, book: BookBotBook, currentTitle: string,
  question: string, storedOutline: unknown, fileRevision?: string, embeddedOutline?: unknown) {
  const { ocr, getClip, getPdfFile, lookupYes24, index, edits: editor } = services;
  const editTools = fileRevision && editor && store.markEditApplied
    ? Object.entries(edits).filter(([kind]) => editor.supports[kind as keyof typeof edits]) : [];
  const canEditOutline = editTools.some(([kind]) => kind === 'outline');
  const outline = canEditOutline ? parseBookOutlineEntries(storedOutline ?? embeddedOutline) : null;
  const tools = [
    ...(ocr ? [pageOcrTool] : []), ...(store.listClips ? [clipListTool] : []), ...(getClip ? [clipTool] : []),
    ...(ocr && getPdfFile ? [pdfTool] : []), ...(lookupYes24 ? [yes24Tool] : []), ...(index ? [indexTool] : []),
    ...editTools.map(([, definition]) => definition),
    ...(outline ? [alignOutline, numberOutline] : []),
    ...(canEditOutline ? [deleteOutline] : []),
    ...(canEditOutline && ocr?.readPdfOutline ? [generateOutline, importOutline] : []),
    ...(ocr && services.requestScan ? [scanTool] : []), ...(ocr?.renderPageImage ? [imageTool] : []),
    ...(editTools.some(([kind]) => kind === 'index') ? [importIndex, setIndexOrigin] : []),
  ];
  let preparedEdit: PreparedBookBotEdit | undefined;
  let pageImage: Awaited<ReturnType<OcrService['renderPageImage']>> | undefined;
  let pageTotal: Promise<number> | undefined;
  const pageCount = () => pageTotal ??= ocr!.pdfPageCount(book.folder, book.filename);
  const latestQuestion = question.normalize('NFKC').toLowerCase();
  const invalid = { error: 'invalid_arguments' };
  const getOcr = (page: number) => ocr!.getCachedPage(book.folder, book.filename, page - 1);
  const prepareOutline = async (entries: unknown, generated?: true) => {
    const change = parseBookBotEdit({ kind: 'outline', entries, generated });
    if (!change) return false;
    preparedEdit = await editor!.prepare(book, change, fileRevision!, storedOutline, pageCount, getOcr) ?? undefined;
    return !!preparedEdit;
  };
  const isOutlineTool = (name: string) => [alignOutline, numberOutline, generateOutline, importOutline, deleteOutline, edits.outline]
    .some(({ function: definition }) => definition.name === name);

  async function invokeOutline(name: string, args: Record<string, unknown>) {
    if (preparedEdit) return { error: 'only_one_edit_per_turn' };
    if (name === alignOutline.function.name || name === numberOutline.function.name) {
      if (!outline) return invalid;
      const numberTitles = name === numberOutline.function.name;
      const firstRow = args.rootKey === undefined ? 0 : outline.findIndex(({ key }) => key === args.rootKey);
      if (firstRow < 0) return invalid;
      const nextPeer = args.rootKey === undefined ? -1
        : outline.findIndex(({ depth }, index) => index > firstRow && depth <= outline[firstRow].depth);
      const total = await pageCount();
      const result = numberTitles
        ? await numberOutlineTitlesFromOcr(book, outline, total, store, { firstRow, endRow: nextPeer < 0 ? outline.length : nextPeer })
        : { ...await matchSavedOutline(book, outline, total, store), eligible: outline.length };
      const { entries, matched, scanned, eligible } = result;
      const changed = entries.filter((entry, i) => numberTitles ? entry.title !== outline[i].title : entry.page !== outline[i].page).length;
      const summary = { scannedPages: scanned, outlineRows: entries.length, matched, changed, unresolved: eligible - matched };
      if (!changed) return { status: 'no_changes', ...summary };
      return await prepareOutline(entries) ? { status: 'queued_for_save', ...summary } : { error: 'invalid_change_or_source_missing' };
    }
    if (name === generateOutline.function.name || name === importOutline.function.name) {
      const importing = name === importOutline.function.name;
      let rows;
      if (importing) {
        if ((args.text === undefined) === (args.pdfPages === undefined)) return invalid;
        let text = '';
        if (typeof args.text === 'string') text = args.text;
        else if (Array.isArray(args.pdfPages) && args.pdfPages.length && args.pdfPages.every(isBookCommentReferencePage) &&
          new Set(args.pdfPages).size === args.pdfPages.length) {
          const total = await pageCount();
          if (args.pdfPages.some((page) => page > total)) return invalid;
          for (const page of args.pdfPages) {
            const cached = await getOcr(page);
            if (!cached?.text.trim()) return { error: 'missing_page_ocr', page };
            text += cached.text + '\n';
            if (text.length > MAX_OUTLINE_TEXT_LENGTH) return { error: 'outline_text_limit' };
          }
        } else return invalid;
        if (!text.trim() || text.length > MAX_OUTLINE_TEXT_LENGTH || text.includes('\0')) return invalid;
        rows = parseOutlineText(text);
        if (!rows.length) return { error: 'no_outline_entries' };
      }
      const result = await ocr!.readPdfOutline!(book.folder, book.filename, rows);
      if (result.status !== 'ok') return { error: result.reason === 'empty' ? 'no_outline_entries' : 'source_unavailable' };
      const linked = result.entries.filter(({ page }) => page !== null).length;
      if (!importing && !linked) return { error: 'no_linked_outline_entries' };
      return await prepareOutline(result.entries, importing ? undefined : true)
        ? { status: 'queued_for_save', outlineRows: result.entries.length, linked, source: result.source ?? 'pdf' }
        : { error: 'invalid_change_or_source_missing' };
    }
    const deleting = name === deleteOutline.function.name;
    if (!deleting && (args.entries === undefined) === (args.updates === undefined)) return invalid;
    const entries = deleting ? [] : args.updates !== undefined
      ? outline && updateOutlineEntries(outline, args.updates) : args.entries;
    return await prepareOutline(entries) ? { status: 'queued_for_save', kind: 'outline' } : invalid;
  }

  return {
    tools,
    get preparedEdit() { return preparedEdit; },
    discardEdit() { preparedEdit = undefined; },
    takeImage() { const result = pageImage; pageImage = undefined; return result; },
    async invoke(name: string, args: Record<string, unknown> | null) {
      const definition = tools.find((entry) => entry.function.name === name);
      if (!definition) return null;
      if (!args || Object.keys(args).some((key) => !Object.hasOwn(definition.function.parameters.properties, key))) return invalid;
      if ((name === importIndex.function.name || name === setIndexOrigin.function.name) && editor && fileRevision) {
        if (preparedEdit) return { error: 'only_one_edit_per_turn' };
        try {
          let raw = '';
          if (name === importIndex.function.name) {
            if ((args.text === undefined) === (args.pdfPages === undefined)) return invalid;
            if (typeof args.text === 'string') raw = args.text;
            else if (Array.isArray(args.pdfPages) && args.pdfPages.length && args.pdfPages.every(isBookCommentReferencePage) &&
              new Set(args.pdfPages).size === args.pdfPages.length && args.pdfPages.length <= await pageCount()) {
              for (const page of args.pdfPages) {
                const cached = await getOcr(page);
                const text = cached?.text;
                if (!text?.trim()) return { error: 'missing_page_ocr', page };
                raw += text + '\n';
                if (raw.length > INDEX_OCR_TEXT_LIMIT) return { error: 'ocr_text_limit' };
              }
            } else return invalid;
            if (!raw.trim() || raw.length > INDEX_OCR_TEXT_LIMIT) return invalid;
          } else if (!args.firstPdfPage || !await index?.read(book)) return invalid;
          const parsed = parseOcrIndex(raw);
          if (raw && !parsed.entries.length) return { error: 'no_index_entries', review: parsed.review.slice(0, 5) };
          const change = parseBookBotEdit({ kind: 'index-import', entries: parsed.entries, firstPdfPage: args.firstPdfPage });
          if (!change) return invalid;
          preparedEdit = await editor.prepare(book, change, fileRevision, storedOutline, pageCount, getOcr) ?? undefined;
          return preparedEdit ? { status: 'queued_for_save', parsedTerms: parsed.entries.length, reviewCount: parsed.review.length,
            review: parsed.review.slice(0, 5).map(line => line.slice(0, 250)) } : { error: 'invalid_change' };
        } catch { return { error: 'source_unavailable' }; }
      }
      if (isOutlineTool(name)) {
        try { return await invokeOutline(name, args); }
        catch { return { error: 'source_unavailable' }; }
      }
      const editKind = editTools.find(([, entry]) => entry.function.name === name)?.[0];
      if (editKind && editor && fileRevision) {
        if (preparedEdit) return { error: 'only_one_edit_per_turn' };
        const change = parseBookBotEdit({ ...args, kind: editKind });
        if (!change) return invalid;
        try {
          preparedEdit = await editor.prepare(book, change, fileRevision, storedOutline, pageCount, getOcr) ?? undefined;
          return preparedEdit ? { status: 'queued_for_save', kind: change.kind } : { error: 'invalid_change_or_source_missing' };
        } catch { return { error: 'source_unavailable' }; }
      }
      try {
        switch (name) {
          case scanTool.function.name:
            if (!isBookCommentReferencePage(args.page) || args.page > await pageCount()) return invalid;
            return { status: 'scan_queued', page: args.page, jobId: await services.requestScan!(args.page) };
          case imageTool.function.name:
            if (!isBookCommentReferencePage(args.page)) return invalid;
            pageImage = await ocr!.renderPageImage(book.folder, book.filename, args.page - 1);
            return { page: args.page, width: pageImage.width, height: pageImage.height };
          case pageOcrTool.function.name: {
            if (!isBookCommentReferencePage(args.page) || !validOffset(args.offset)) return invalid;
            const result = await getOcr(args.page);
            if (result) return { page: args.page, source: result.source, edited: !!result.edited, ...section(result.text, args.offset ?? 0) };
            // OcrService checks the current PDF stamp before falling back to its text index.
            return { page: args.page, status: 'no_saved_ocr' };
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
