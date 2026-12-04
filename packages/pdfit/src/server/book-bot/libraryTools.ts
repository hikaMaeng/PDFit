import { BOOK_COMMENT_ID, isBookCommentReferencePage } from '../../common/protocol/book-comments/index.js';
import { bookIndexDestination, bookIndexTermKey, type BookIndexStore } from '../../common/protocol/book-index/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import { parseBookBotEdit } from '../../common/protocol/book-bot/edit.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { MAX_OUTLINE_TEXT_LENGTH, parseOutlineText } from '../../common/outlines/bookstoreOutline.js';
import { buildOutlineFromSavedOcr, matchSavedOutline, numberOutlineTitlesFromOcr } from './outlineOcr.js';
import { INDEX_OCR_TEXT_LIMIT, parseOcrIndex } from '../../common/protocol/book-index/parseOcrIndex.js';
import type { BookmarkRecord } from '../../common/protocol/bookmarks/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { Yes24PublicBook } from '../services/tagSuggestion.js';
import type { BookBotEdits, PreparedBookBotEdit } from './edits.js';
import type { BookBotStore } from './types.js';
import { parseTranslationRequest, TRANSLATION_LANGUAGE_NAMES } from '../../common/protocol/page-translation/index.js';
import { PageTranslationFailure, type PageTranslationService } from '../page-translation/service.js';
import { parseViewerOperation, viewerOperationDefinition, viewerOperations } from '../../common/protocol/book-bot/operation.js';
import type { BookBotOperations, BookBotOperationContext, OperationImage } from './operations.js';

const page = { type: 'integer', minimum: 1, description: 'The 1-based PDF viewer page, independent of the printed page number.' };
const offset = { type: 'integer', minimum: 0, description: 'Offset returned by the previous result; starts at zero.' };
const term = { type: 'string', maxLength: 250 };
const string = { type: 'string' };
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const region = { type: 'object', properties: Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, { type: 'number', minimum: 0, maximum: 1 }])),
  required: ['x', 'y', 'width', 'height'], additionalProperties: false, description: 'Fractions of the displayed PDF page, measured from the top left.' };
const language = { type: 'string', enum: Object.keys(TRANSLATION_LANGUAGE_NAMES) };

function tool(name: string, description: string, properties: Record<string, object> = {}, required: string[] = []) {
  return { type: 'function', function: { name, description,
    parameters: { type: 'object', properties, required, additionalProperties: false } } };
}

const pageOcrTool = tool('get_page_ocr', 'Read raw saved OCR text for one PDF page. Follow nextOffset for more text. For outline edits, the OCR import, title-number recovery, and destination matching tools read their own OCR.', { page, offset }, ['page']);
const scanTool = tool('scan_page_ocr', 'Request a fresh viewer OCR scan of one PDF page, even if already scanned. Returns a receipt immediately. This chat receives a completion or failure message later. Do not poll or repeat the request.', { page }, ['page']);
const imageTool = tool('read_pdf_page_image', 'See the actual PDF page as a high-resolution image in the next model round, including diagrams, layout and typography.', { page }, ['page']);
const importIndex = tool('import_book_index_from_ocr', 'Create or extend the subject index (찾아보기) using the viewer OCR-text importer. Supply PDF pages containing the printed index, in order, or actual pasted OCR text. Printed references are preserved. Use get_book_index and edit_book_index for later corrections.',
  { pdfPages: { type: 'array', items: page, uniqueItems: true }, text: string, firstPdfPage: page });
const setIndexOrigin = tool('set_book_index_first_page', 'Change the PDF destination of printed page 1 for the saved subject index, using the same offset editor as the viewer.', { firstPdfPage: page }, ['firstPdfPage']);
const clipListTool = tool('list_book_clips', 'List saved clips in the open book with their IDs, PDF pages, OCR status and whether a reader comment exists.', { page, offset });
const clipTool = tool('get_book_clip', 'Read saved OCR text and the reader comment of one clip. Use an ID from list_book_clips. Follow each nextOffset for more text.',
  { id: { type: 'string', format: 'uuid' }, ocrOffset: offset, commentOffset: offset }, ['id']);
const createClip = tool('create_clip', 'Save one image region as a clip with its own comment and colors.',
  { page, rect: region, comment: string, borderColor: color, fillColor: color, fillOpacity: { type: 'number', minimum: 0, maximum: 1 } }, ['page', 'rect']);
const readTranslation = tool('read_translation', 'Read an existing saved translation.', { page, offset }, ['page']);
const saveTranslation = tool('save_translation', 'Run translation and save it in the viewer. Supply text only for a manual original, otherwise saved OCR is used.',
  { page, source: language, target: language, text: string }, ['page']);
const pdfTool = tool('get_pdf_info', 'Read file metadata (server path, byte size, page count, page dimensions, sampled page content types). Use for questions about the file itself. It does not read outline headings, their links, or the page OCR text.');
const yes24Tool = tool('lookup_yes24_book', 'Look up a book on YES24 only when the reader asks for bookstore information. Defaults to the open book. Provide another title or ISBN only if the latest question contains it.',
  { title: { type: 'string', maxLength: 250 }, isbn: { type: 'string', pattern: '^97[89][0-9]{10}$' } });
const indexTool = tool('get_book_index', 'Read the subject index (찾아보기). Filter by term or continue with nextOffset. The table of contents (목차) is in book.outline.', { term, offset });
const alignOutline = tool('align_outline_pages_from_ocr', 'Match clickable table-of-contents PDF destinations to body pages using saved OCR. Use only for a destination or page-link correction (이동할 PDF 쪽수, 페이지 링크). Never use it to add or change title text such as 7. or 7.1. Unresolved links keep their existing values.');
const numberOutline = tool('number_outline_titles_from_ocr', 'Recover missing chapter and section number prefixes such as 7. and 7.1 in table-of-contents titles (제목 번호 복원). The tool searches saved OCR itself. Call it directly for OCR-based numbering of the whole outline or a named chapter and its subheadings. Changes title text only when the OCR supports it.',
  { rootKey: { type: 'string', description: 'Key of the existing chapter or section in book.outline. Includes its descendants. Omit for the entire outline.' } });
const generateOutline = tool('regenerate_book_outline', 'Regenerate the entire outline. Use source="ocr" to build and link a new outline from the saved OCR across the book. This reads OCR directly. Omit source for Contents popup regeneration from PDF bookmarks or YES24.',
  { source: { type: 'string', enum: ['ocr', 'pdf'] } });
const importOutline = tool('build_book_outline_from_text', 'Replace the outline using the reader’s original contents text or saved OCR of the printed contents pages (원문으로 만들기 / Build from text). Supply exactly one source. PDF body pages are used to match links, not as the source of the contents.',
  { text: { type: 'string', description: 'Contents text supplied by the reader.' },
    pdfPages: { type: 'array', items: page, uniqueItems: true, description: 'Ordered PDF viewer page numbers that contain the printed table of contents in saved OCR.' } });
const deleteOutline = tool('delete_book_outline', 'Reset the entire table of contents of the current book (목차 초기화 / 목차 전체 삭제). Use only when the reader explicitly asks to clear it. The viewer keeps it empty until rebuilt or edited.');
const outlineRowProperties = {
  key: { type: 'string', description: 'Unique dot-separated numeric key, such as 2.1. Copy existing keys from book.outline.' },
  title: { type: 'string', description: 'Displayed heading text, including any number prefix.' },
  depth: { type: 'integer', minimum: 0, description: 'Nesting level. Zero is top level.' },
  page: { type: ['integer', 'null'], minimum: 1, description: '1-based PDF viewer destination. Use null to clear the link.' },
};

const edits = {
  comment: tool('add_page_comment', 'Add a reader comment to one PDF page. The server saves it with the reply.',
    { page, body: string, attachPageImage: { type: 'boolean', description: 'Render and attach an image of this page in the same call.' }, imageRect: region }, ['page']),
  clip: createClip,
  outline: tool('edit_book_outline', 'Make explicit table-of-contents edits, such as a title the reader supplies, a known PDF link, a nesting level, or deletion of specific rows. Supply exactly one of updates, removeKeys or entries. For recovering title numbers from OCR, use number_outline_titles_from_ocr.', {
    updates: { type: 'array', description: 'Existing keys and only the fields to change.',
      items: { type: 'object', properties: outlineRowProperties, required: ['key'], additionalProperties: false } },
    removeKeys: { type: 'array', items: outlineRowProperties.key, uniqueItems: true, minItems: 1,
      description: 'Only the keys of the individual rows to remove. Unlisted rows are kept.' },
    entries: { type: 'array', description: 'Complete desired outline in order. Use to add or reorder rows, or to replace the outline with supplied entries.',
      items: { type: 'object', properties: outlineRowProperties,
      required: ['key', 'title', 'depth', 'page'], additionalProperties: false } },
  }),
  index: tool('edit_book_index', 'Correct subject-index data: add a term, change printed page numbers, rename previousTerm to term, or delete a term with pages=null.',
    { term, previousTerm: term, pages: { type: ['array', 'null'], items: { type: 'integer', minimum: 1 } }, firstPdfPage: page }, ['term', 'pages']),
  'index-reset': tool('reset_book_index', 'Clear all saved index entries and page mapping of the current book.'),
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
  translation?: PageTranslationService;
  operations?: BookBotOperations;
  requestScan?: (page: number) => Promise<string>;
};

function group(name: string, description: string, available: ReturnType<typeof tool>[],
  actions: Record<string, ReturnType<typeof tool>>) {
  const enabled = new Map(Object.entries(actions).filter(([, definition]) => available.includes(definition)));
  if (!enabled.size) return [];
  const properties = Object.assign({}, ...Array.from(enabled.values(), ({ function: fn }) => fn.parameters.properties));
  const definition = tool(name, description, { action: { type: 'string', enum: [...enabled.keys()] }, ...properties }, ['action']);
  return [{ definition, enabled }];
}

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

function removeOutlineEntries(outline: NonNullable<ReturnType<typeof parseBookOutlineEntries>>, removeKeys: unknown) {
  if (!Array.isArray(removeKeys) || !removeKeys.length || removeKeys.length >= outline.length) return null;
  const keys = new Set(removeKeys);
  if (keys.size !== removeKeys.length) return null;
  const entries = outline.filter(({ key }) => !keys.has(key));
  return outline.length - entries.length === keys.size ? entries : null;
}

export function createBookBotLibraryTools(services: BookBotLibraryServices, store: BookBotStore, book: BookBotBook, currentTitle: string,
  question: string, storedOutline: unknown, fileRevision?: string, embeddedOutline?: unknown, context: BookBotOperationContext = {}) {
  const { ocr, getClip, getPdfFile, lookupYes24, index, edits: editor, translation, operations } = services;
  const editTools = fileRevision && editor && store.markEditApplied
    ? Object.entries(edits).filter(([kind]) => editor.supports[kind as keyof typeof edits]) : [];
  const canEditOutline = editTools.some(([kind]) => kind === 'outline');
  const outline = canEditOutline ? parseBookOutlineEntries(storedOutline ?? embeddedOutline) : null;
  const available = [
    ...(ocr ? [pageOcrTool] : []), ...(store.listClips ? [clipListTool] : []), ...(getClip ? [clipTool] : []),
    ...(ocr && getPdfFile ? [pdfTool] : []), ...(lookupYes24 ? [yes24Tool] : []), ...(index ? [indexTool] : []),
    ...editTools.map(([, definition]) => definition),
    ...(outline ? [alignOutline, numberOutline] : []),
    ...(canEditOutline ? [deleteOutline] : []),
    ...(canEditOutline && ocr?.readPdfOutline ? [generateOutline, importOutline] : []),
    ...(ocr && fileRevision && services.requestScan ? [scanTool] : []), ...(ocr?.renderPageImage ? [imageTool] : []),
    ...(editTools.some(([kind]) => kind === 'index') ? [importIndex, setIndexOrigin] : []),
    ...(translation ? [readTranslation] : []),
    ...(translation && fileRevision && editor?.supports.translation && store.markEditApplied ? [saveTranslation] : []),
  ];
  const groups = [
    ...group('pdf_page', 'Read a page image or saved OCR, request a scan or edit saved OCR. Use PDF page numbers starting at one.',
      available, { image: imageTool, ocr: pageOcrTool, scan: scanTool, edit: edits.ocr }),
    ...group('book_clip', 'List or read clips, or create a clip with page, top-left rect, optional clip comment and colors.',
      available, { list: clipListTool, get: clipTool, create: createClip }),
    ...group('book_comment', 'Save a page comment. Set attachPageImage:true to render and attach that page in this call.',
      available, { create: edits.comment }),
    ...group('page_translation', 'Use save_new to translate and save a PDF page. It loads saved OCR itself unless you supply the original text. Use read_saved to retrieve a saved translation.',
      available, { read_saved: readTranslation, save_new: saveTranslation }),
    ...group('book_index', 'Manage the subject index (찾아보기, 인덱스). Reference pages printed in the book. Use reset without other fields only when the reader explicitly asks to clear all entries and page mapping.',
      available, { read: indexTool, edit: edits.index, import_ocr: importIndex, set_first_page: setIndexOrigin, reset: edits['index-reset'] }),
    ...group('pdf_document', 'Inspect file properties, rotate or modify PDF pages, download a file, copy text or change its cover.', available, { inspect: pdfTool }),
  ];
  const grouped = new Set(groups.flatMap(({ enabled }) => [...enabled.values()]));
  const domainDescriptions: Record<string, string> = {
    book_annotation: 'List or draw PDF annotations. Edit or delete a saved annotation by its ID.',
    book_details: 'Find exact text or read and change tags, favorite and saved reading position.',
    book_index: 'Read or edit the subject index (찾아보기).',
    viewer: 'Read or control the reader’s open viewer tab. Configure display, open a panel or navigate to a page.',
    pdf_document: 'Download or edit the PDF file, export its metadata or copy text in the open viewer.',
  };
  const extensions = operations ? Object.entries(viewerOperations).flatMap(([domain, actions]) => {
    const existing = groups.find(({ definition }) => definition.function.name === domain)?.definition;
    const enabled = Object.entries(actions).filter(([action, spec]) => operations.available(domain, action) &&
      (spec.scope === 'read' || (fileRevision && editor && store.markEditApplied)) &&
      (spec.scope !== 'viewer' || !!context.viewer) && (domain !== 'viewer' || !!context.viewer));
    if (!enabled.length) return [];
    const supported = new Set([...((existing?.function.parameters.properties.action as { enum: string[] } | undefined)?.enum ?? []),
      ...enabled.map(([action]) => action)]);
    const fields = Object.assign({}, existing?.function.parameters.properties, ...enabled.map(([, spec]) => spec.properties));
    const description = existing?.function.description ?? domainDescriptions[domain];
    return [tool(domain, description + ' ' + enabled.map(([action, spec]) => action + ': ' + spec.description).join(' '),
      { ...fields, action: { type: 'string', enum: [...supported] } }, ['action'])];
  }) : [];
  const extended = new Set(extensions.map(entry => entry.function.name));
  const tools = [...available.filter(definition => !grouped.has(definition)),
    ...groups.filter(({ definition }) => !extended.has(definition.function.name)).map(({ definition }) => definition), ...extensions];
  const pendingImages = new Set<number>();
  const deliveredImages = new Set<number>();
  let preparedEdit: PreparedBookBotEdit | undefined;
  let pageImage: OperationImage | undefined;
  let pageTotal: Promise<number> | undefined;
  const pageCount = () => pageTotal ??= ocr!.pdfPageCount(book.folder, book.filename);
  context = { ...context, question };
  const latestQuestion = question.normalize('NFKC').toLowerCase();
  const invalid = { error: 'invalid_arguments' };
  const getOcr = (page: number) => ocr!.getCachedPage(book.folder, book.filename, page - 1);
  const prepareOutline = async (entries: unknown, generated?: true) => {
    const change = parseBookBotEdit({ kind: 'outline', entries, generated });
    if (!change) return false;
    preparedEdit = await editor!.prepare(book, change, fileRevision!, storedOutline, pageCount, getOcr) ?? undefined;
    return !!preparedEdit;
  };
  const buildOcrOutline = canEditOutline && ocr?.readPdfOutline ? async () => {
    const total = await pageCount();
    const { entries, scanned, source } = await buildOutlineFromSavedOcr(book, currentTitle, total, store);
    const summary = { scannedPages: scanned, totalPages: total, outlineRows: entries.length,
      linked: entries.filter(({ page }) => page !== null).length, source };
    if (!summary.linked) return { error: 'no_linked_outline_entries' as const, ...summary };
    return await prepareOutline(entries, true)
      ? { status: 'queued_for_save' as const, ...summary }
      : { error: 'invalid_change_or_source_missing' as const, ...summary };
  } : undefined;
  const prepareIndex = async (raw: string, firstPdfPage: unknown) => {
    if (preparedEdit) return { error: 'only_one_edit_per_turn' as const };
    const parsed = parseOcrIndex(raw);
    if (raw && !parsed.entries.length) return { error: 'no_index_entries' as const, review: parsed.review.slice(0, 5) };
    const change = parseBookBotEdit({ kind: 'index-import', entries: parsed.entries, firstPdfPage });
    if (!change) return invalid;
    preparedEdit = await editor!.prepare(book, change, fileRevision!, storedOutline, pageCount, getOcr) ?? undefined;
    return preparedEdit ? { status: 'queued_for_save' as const, parsedTerms: parsed.entries.length, reviewCount: parsed.review.length,
      review: parsed.review.slice(0, 5).map(line => line.slice(0, 250)) } : { error: 'invalid_change' as const };
  };
  const importOcrIndex = available.includes(importIndex) ? async (args: Record<string, unknown>) => {
    if (preparedEdit) return { error: 'only_one_edit_per_turn' as const };
    if ((args.text === undefined) === (args.pdfPages === undefined)) return invalid;
    try {
      let raw = '';
      if (typeof args.text === 'string') raw = args.text;
      else if (ocr && Array.isArray(args.pdfPages) && args.pdfPages.length && args.pdfPages.every(isBookCommentReferencePage) &&
        new Set(args.pdfPages).size === args.pdfPages.length) {
        const total = await pageCount();
        const outOfRange = args.pdfPages.find(page => page > total);
        if (outOfRange !== undefined) return { error: 'page_out_of_range' as const, page: outOfRange, total };
        for (const page of args.pdfPages) {
          const text = (await getOcr(page))?.text;
          if (!text?.trim()) return { error: 'missing_page_ocr' as const, page };
          raw += text + '\n';
          if (raw.length > INDEX_OCR_TEXT_LIMIT) return { error: 'ocr_text_limit' as const };
        }
      } else return invalid;
      if (!raw.trim() || raw.length > INDEX_OCR_TEXT_LIMIT) return invalid;
      return await prepareIndex(raw, args.firstPdfPage);
    } catch { return { error: 'source_unavailable' as const }; }
  } : undefined;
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
      if (!importing && args.source === 'ocr') return buildOcrOutline ? await buildOcrOutline() : invalid;
      if (!importing && args.source !== undefined && args.source !== 'pdf') return invalid;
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
    if (!deleting && [args.entries, args.updates, args.removeKeys].filter(value => value !== undefined).length !== 1) return invalid;
    const entries = deleting ? [] : args.updates !== undefined ? outline && updateOutlineEntries(outline, args.updates)
      : args.removeKeys !== undefined ? outline && removeOutlineEntries(outline, args.removeKeys) : args.entries;
    return await prepareOutline(entries) ? { status: 'queued_for_save', kind: 'outline' } : invalid;
  }

  return {
    tools,
    buildOcrOutline,
    importOcrIndex,
    get preparedEdit() { return preparedEdit; },
    discardEdit() { preparedEdit = undefined; },
    takeImage() { const result = pageImage; pageImage = undefined; return result; },
    confirmImage(page: number) { deliveredImages.add(page); },
    nextRound() {
      for (const page of deliveredImages) pendingImages.delete(page);
      deliveredImages.clear();
    },
    async invoke(name: string, args: Record<string, unknown> | null) {
      const action = typeof args?.action === 'string' ? args.action : '';
      const spec = viewerOperationDefinition(name, action);
      const simpleComment = name === 'book_comment' && action === 'create' &&
        args?.referencePages === undefined && args?.images === undefined && args?.page !== undefined;
      if (operations && spec && args && !simpleComment) {
        const offered = tools.find(entry => entry.function.name === name);
        const actions = offered?.function.parameters.properties.action as { enum?: string[] } | undefined;
        if (!actions?.enum?.includes(action) || !operations.available(name, action)) return invalid;
        const { action: _action, ...parameters } = args;
        const operation = parseViewerOperation(name, action, parameters);
        if (!operation) return { ...invalid, allowed: Object.keys(spec.properties), required: spec.required };
        if (spec.scope !== 'read' && (preparedEdit || !fileRevision || !editor || !store.markEditApplied)) return invalid;
        if (spec.scope === 'viewer' && !context.viewer) return { error: 'viewer_unavailable' };
        if (name === 'book_annotation' && action === 'create' && pendingImages.has(args.page as number)) return { error: 'page_image_not_seen' };
        try {
          if (spec.scope === 'read') return await operations.read(book, operation, context, image => { pageImage = image; });
          const prepared = await operations.prepare(book, operation, context);
          if (!prepared) return { error: 'invalid_change_or_source_missing' };
          preparedEdit = { change: { kind: 'operation', operation }, fileRevision: fileRevision!, expected: null, target: null, operation: prepared };
          return { status: 'queued_for_save', scope: spec.scope, action };
        } catch { return { error: 'source_unavailable' }; }
      }
      const capability = groups.find(({ definition }) => definition.function.name === name);
      if (capability) {
        if (typeof args?.action !== 'string') return invalid;
        const method = capability.enabled.get(args.action);
        if (!method) return invalid;
        const { action: _action, ...parameters } = args;
        args = parameters;
        name = method.function.name;
      }
      const definition = (capability ? available : tools).find((entry) => entry.function.name === name);
      if (!definition) return null;
      const parameters = definition.function.parameters;
      if (!args || parameters.required.some(key => !Object.hasOwn(args!, key)) ||
        Object.keys(args).some(key => !Object.hasOwn(parameters.properties, key))) {
        return { ...invalid, allowed: Object.keys(parameters.properties), required: parameters.required };
      }
      if (name === importIndex.function.name && importOcrIndex) return importOcrIndex(args);
      if (name === setIndexOrigin.function.name) {
        if (preparedEdit) return { error: 'only_one_edit_per_turn' };
        try {
          if (!args.firstPdfPage || !await index?.read(book)) return invalid;
          return await prepareIndex('', args.firstPdfPage);
        } catch { return { error: 'source_unavailable' }; }
      }
      if (isOutlineTool(name)) {
        try { return await invokeOutline(name, args); }
        catch { return { error: 'source_unavailable' }; }
      }
      const editKind = editTools.find(([, entry]) => entry.function.name === name)?.[0];
      if (editKind && editor && fileRevision) {
        if (preparedEdit) return { error: 'only_one_edit_per_turn' };
        if (editKind === 'clip' && isBookCommentReferencePage(args.page) && pendingImages.has(args.page)) return { error: 'page_image_not_seen' };
        if (editKind === 'comment' && args.attachPageImage !== undefined && typeof args.attachPageImage !== 'boolean') return invalid;
        const change = parseBookBotEdit({ ...(editKind === 'clip' && { borderColor: '#f59e0b' }),
          ...(editKind === 'comment' && { body: '' }), ...args,
          ...(editKind === 'comment' && args.attachPageImage === false && { attachPageImage: undefined }), kind: editKind });
        if (!change) return invalid;
        try {
          preparedEdit = await editor.prepare(book, change, fileRevision, storedOutline, pageCount, getOcr) ?? undefined;
          return preparedEdit ? { status: 'queued_for_save', kind: change.kind } : { error: 'invalid_change_or_source_missing' };
        } catch { return { error: 'source_unavailable' }; }
      }
      try {
        switch (name) {
          case readTranslation.function.name: {
            if (!isBookCommentReferencePage(args.page) || !validOffset(args.offset)) return invalid;
            const saved = await translation!.read({ ...book, page: args.page });
            return saved?.translation ? { page: args.page, languages: saved.translation.languages,
              ...section(saved.translation.markdown, args.offset ?? 0) } : { status: 'no_saved_translation' };
          }
          case saveTranslation.function.name: {
            if (preparedEdit) return { error: 'only_one_edit_per_turn' };
            if (!isBookCommentReferencePage(args.page) || args.page > await pageCount()) return invalid;
            const saved = await translation!.read({ ...book, page: args.page });
            if (!saved) return { error: 'not_found' };
            const request = parseTranslationRequest({ ...book, page: args.page,
              languages: { source: args.source === undefined ? saved.languages.source : args.source,
                target: args.target === undefined ? saved.languages.target : args.target },
              input: args.text === undefined ? { mode: 'ocr' } : { mode: 'manual', text: args.text } });
            if (!request) return invalid;
            preparedEdit = await editor!.prepareTranslation(request, fileRevision!);
            return { status: 'queued_for_save', kind: 'translation', page: args.page };
          }
          case scanTool.function.name:
            if (!isBookCommentReferencePage(args.page) || args.page > await pageCount()) return invalid;
            return { status: 'scan_queued', page: args.page, jobId: await services.requestScan!(args.page) };
          case imageTool.function.name: {
            if (!isBookCommentReferencePage(args.page)) return invalid;
            pendingImages.add(args.page);
            pageImage = await ocr!.renderPageImage(book.folder, book.filename, args.page - 1, 1280);
            return { page: args.page, width: pageImage.width, height: pageImage.height, coordinates: 'normalized_page_top_left' };
          }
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
              style: { borderColor: clip.borderColor, fillColor: clip.fillColor, fillOpacity: clip.fillOpacity }, updatedAt: clip.updatedAt,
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
        return { error: error instanceof PageTranslationFailure ? error.code : (error as { status?: number }).status === 404 ? 'not_found' : 'source_unavailable' };
      }
      return null;
    },
  };
}

export type BookBotLibraryTools = ReturnType<typeof createBookBotLibraryTools>;
