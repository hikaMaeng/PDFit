import { TRANSLATION_LANGUAGE_NAMES } from '../page-translation/index.js';

type Rule = {
  type: 'integer' | 'number' | 'string' | 'boolean' | 'object' | 'array';
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  items?: Rule;
  pattern?: string;
  description?: string;
  properties?: Record<string, Rule>;
  required?: readonly string[];
  additionalProperties?: false;
};

const number = (minimum: number, maximum: number): Rule => ({ type: 'number', minimum, maximum });
const integer = (minimum: number, maximum: number): Rule => ({ type: 'integer', minimum, maximum });
const text = (maxLength: number): Rule => ({ type: 'string', maxLength });
const oneOf = (...values: string[]): Rule => ({ type: 'string', enum: values });
const bool: Rule = { type: 'boolean' };
const page = { ...integer(1, 999_999), description: '1-based PDF page, independent of printed references' };
const offset = integer(0, 1_000_000);
const uuid: Rule = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' };
const color: Rule = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const fraction = number(0, 1);
const point: Rule = { type: 'object', properties: { x: fraction, y: fraction }, required: ['x', 'y'], additionalProperties: false };
const rect: Rule = { type: 'object', properties: { ...point.properties, width: fraction, height: fraction },
  required: ['x', 'y', 'width', 'height'], additionalProperties: false };
const list = (items: Rule, maxItems: number): Rule => ({ type: 'array', items, maxItems });
const language = oneOf(...Object.keys(TRANSLATION_LANGUAGE_NAMES));
const style = { color, opacity: fraction, strokeWidth: number(0.1, 100), fillColor: color, fillOpacity: fraction, clearFill: bool };
const geometry = { rect, start: point, end: point, points: list(point, 512), text: text(12_000), fontSize: number(3, 200) };
const attachments: Rule = { type: 'object', properties: { page, rect, clipId: uuid, attachment: integer(1, 3), name: text(200) },
  additionalProperties: false };

type Scope = 'read' | 'save' | 'viewer';
type OperationDefinition = { scope: Scope; description: string; properties: Record<string, Rule>; required: string[] };
const define = (scope: Scope, description: string, properties: Record<string, Rule> = {}, required: string[] = []): OperationDefinition =>
  ({ scope, description, properties, required });

export const viewerOperations = {
  pdf_page: {
    text: define('read', 'Read native PDF text, optionally from a normalized region.', { page, rect, offset }, ['page']),
    selection: define('read', 'Read the text selected in this viewer tab when the reader sent the question.'),
    scan_status: define('read', 'Get the current or most recent scan job.'),
    scan_pages: define('read', 'List PDF pages that already have saved OCR.', { offset }),
    scan_range: define('save', 'Scan from startPage through endPage. Omit both for the whole PDF.', { startPage: page, endPage: page }),
    cancel_scan: define('save', 'Cancel the specified scan job.', { id: uuid }, ['id']),
    retry_scan: define('save', 'Retry a missing page of a finished scan. Omit page only if the job reports failedPage.', { id: uuid, page }, ['id']),
  },
  book_clip: {
    image: define('read', 'See the saved clip image, including when its original page was deleted.', { id: uuid }, ['id']),
    update: define('save', 'Change an existing clip style or its own note. Use clearFill or clearComment to remove them.',
      { id: uuid, borderColor: color, fillColor: color, fillOpacity: fraction, comment: text(10_000), clearFill: bool, clearComment: bool }, ['id']),
    delete: define('save', 'Delete one saved clip by ID.', { id: uuid }, ['id']),
    scan: define('save', 'Re-read OCR from a saved clip.', { id: uuid }, ['id']),
  },
  book_comment: {
    list: define('read', 'List book comments, optionally on a referenced PDF page.', { page, offset }),
    get: define('read', 'Read one comment and its existing image IDs.', { id: uuid, offset }, ['id']),
    image: define('read', 'See an existing image attached to a comment.', { id: uuid, imageId: uuid }, ['id', 'imageId']),
    create: define('save', 'Write a book comment. Specify referencePages and images from PDF pages, existing clips or numbered chat attachments.',
      { referencePages: list(page, 100), images: list(attachments, 4), body: text(10_000) }),
    update: define('save', 'Edit a comment. Omit fields to keep them. keepImageIds selects existing attachments to retain.',
      { id: uuid, referencePages: list(page, 100), images: list(attachments, 4), keepImageIds: list(uuid, 4), body: text(10_000) }, ['id']),
    delete: define('save', 'Delete a book comment and its attachments.', { id: uuid }, ['id']),
  },
  page_translation: {
    edit: define('save', 'Correct the saved result without retranslating the source.', { page, markdown: text(48_000) }, ['page', 'markdown']),
    preferences: define('read', 'Read the book’s default source and target languages.'),
    set_languages: define('save', 'Set default translation languages for this book.', { source: language, target: language }),
  },
  book_annotation: {
    list: define('read', 'List page annotations and their IDs. Coordinates are fractions of the displayed PDF page.', { page, offset }),
    create: define('save', 'Draw a highlight, text box, ink, rectangle, circle, line or arrow. Coordinates are fractions from the page image’s top left.',
      { page, shape: oneOf('highlight', 'text', 'ink', 'rectangle', 'circle', 'line', 'arrow'), ...geometry, ...style }, ['page', 'shape']),
    update: define('save', 'Edit an annotation by ID. Supply only the new geometry or style fields.', { id: uuid, ...geometry, ...style }, ['id']),
    delete: define('save', 'Delete an annotation by ID.', { id: uuid }, ['id']),
  },
  book_details: {
    get: define('read', 'Read the book’s tags, favorite, cover and saved reading position.'),
    add_tag: define('save', 'Add a tag to this book.', { tag: text(120) }, ['tag']),
    remove_tag: define('save', 'Remove the tag from this book.', { tag: text(120) }, ['tag']),
    set_tag_color: define('save', 'Set the library-wide color of a tag attached to this book.', { tag: text(120), color }, ['tag', 'color']),
    set_favorite: define('save', 'Change the book’s favorite state.', { enabled: bool }, ['enabled']),
    save_position: define('save', 'Save the page to reopen later without navigating the tab.', { page }, ['page']),
    find: define('read', 'Search exact text in this book. Use semantic search_current_book for meaning.',
      { query: text(200), scope: oneOf('outline', 'page-ocr', 'book-comment', 'clip-ocr', 'clip-memo', 'bot-session'), offset }, ['query']),
    find_cover: define('read', 'Find an existing bookstore cover for this document by its title or the explicit search query.',
      { query: text(200), source: oneOf('YES24', 'Open Library') }),
  },
  book_index: {
    mapping: define('save', 'Set a piecewise printed-to-PDF page mapping. Every row has a printed page and an offset or removed=true.',
      { mapping: list({ type: 'object', properties: { page, offset: integer(-999_999, 999_999), removed: bool },
        required: ['page'], additionalProperties: false }, 200) }, ['mapping']),
  },
  viewer: {
    state: define('read', 'Read the state of the viewer tab that sent the question.'),
    navigate: define('viewer', 'Move this viewer tab to a PDF page.', { page }, ['page']),
    configure: define('viewer', 'Set the viewer layout, zoom/fit, scroll, deskew, colors or canvas position.',
      { zoom: integer(25, 800), zoomStep: oneOf('in', 'out'), fit: oneOf('width', 'height', 'page'), layout: oneOf('single', 'double'), coverAlone: bool,
        continuous: bool, deskew: bool, invert: bool, brightness: number(-1, 1), contrast: number(0, 2),
        saturation: number(0, 2), background: color,
        canvas: oneOf('left', 'right', 'reset', 'enable', 'disable'), panX: number(-2, 2), panY: number(-2, 2) }),
    open: define('viewer', 'Open a built-in viewer panel. For search you can supply a query.',
      { panel: oneOf('outline', 'index', 'search', 'ocr', 'translation', 'comments', 'clips', 'export', 'chat_history', 'chat'),
        page, query: text(200), scope: oneOf('outline', 'page-ocr', 'book-comment', 'clip-ocr', 'clip-memo', 'bot-session', 'semantic'),
        resultId: text(100), sessionId: uuid }, ['panel']),
    select_text: define('viewer', 'Select a unique exact phrase on a PDF page. The viewer opens that page first.', { page, text: text(5_000) }, ['page', 'text']),
    new_chat: define('viewer', 'Open a new Bot conversation in this tab.'),
    undo: define('viewer', 'Undo an annotation edit in this tab.'),
    redo: define('viewer', 'Redo an annotation edit in this tab.'),
    select_tool: define('viewer', 'Select the requested drawing or selection tool in this tab.',
      { tool: oneOf('select', 'bookmark', 'highlight', 'text', 'pen', 'rectangle', 'circle', 'line', 'arrow') }, ['tool']),
  },
  pdf_document: {
    download: define('viewer', 'Download the PDF, a PDF page range or document metadata as Markdown or JSON.',
      { startPage: page, endPage: page, format: oneOf('pdf', 'markdown', 'json') }),
    copy: define('viewer', 'Copy text to the clipboard. Omit text to copy the current PDF text selection.', { text: text(32_000) }),
    edit: define('viewer', 'Rotate, replace, insert or delete an actual PDF page. Use page and operation=left/right to rotate 90 degrees. For an image, use its 1-based chat attachment.',
      { page, operation: oneOf('left', 'right', 'replace', 'delete', 'insert-before', 'insert-after'), attachment: integer(1, 3) }, ['page', 'operation']),
    set_cover: define('viewer', 'Change the library cover from a chat attachment or a cover returned by book_details.find_cover.',
      { attachment: integer(1, 3), imageUrl: text(500), source: oneOf('YES24', 'Open Library'), title: text(300) }),
    restore_cover: define('viewer', 'Restore the library cover to the rendered first page.'),
  },
} satisfies Record<string, Record<string, OperationDefinition>>;

export type OperationDomain = keyof typeof viewerOperations;
export type ViewerOperation = { domain: OperationDomain; action: string; args: Record<string, unknown> };
const catalogue: Record<string, Record<string, OperationDefinition>> = viewerOperations;
const owns = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
export function viewerOperationDefinition(domain: string, action: string) {
  return owns(catalogue, domain) && owns(catalogue[domain], action) ? catalogue[domain][action] : undefined;
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(rule: Rule, value: unknown): boolean {
  switch (rule.type) {
    case 'string':
      return typeof value === 'string' && !value.includes('\0') && value.length <= (rule.maxLength ?? 10_000) &&
        (!rule.enum || rule.enum.includes(value)) && (!rule.pattern || new RegExp(rule.pattern).test(value));
    case 'number':
    case 'integer':
      return typeof value === 'number' && Number.isFinite(value) && (rule.type !== 'integer' || Number.isSafeInteger(value)) &&
        value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
    case 'boolean': return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value) && value.length <= (rule.maxItems ?? 100) && !!rule.items && value.every(entry => check(rule.items!, entry));
    case 'object':
      return record(value) && validateFields(rule.properties ?? {}, rule.required ?? [], value);
  }
}

function validateFields(properties: Record<string, Rule>, required: readonly string[], args: Record<string, unknown>) {
  return required.every(key => owns(args, key)) &&
    Object.entries(args).every(([key, value]) => owns(properties, key) && check(properties[key], value));
}

export function parseViewerOperation(domain: string, action: string, args: unknown): ViewerOperation | null {
  const definition = viewerOperationDefinition(domain, action);
  return definition && record(args) && validateFields(definition.properties, definition.required, args)
    ? { domain: domain as OperationDomain, action, args } : null;
}

export function parseStoredViewerOperation(value: unknown): ViewerOperation | null {
  return record(value) && typeof value.domain === 'string' && typeof value.action === 'string'
    ? parseViewerOperation(value.domain, value.action, value.args) : null;
}
