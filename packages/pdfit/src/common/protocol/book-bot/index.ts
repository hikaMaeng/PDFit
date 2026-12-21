import { BOOK_COMMENT_ID, parseCommentBook, type CommentBook } from '../book-comments/index.js';
import { isLibraryFolderPath } from '../library-folder/index.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../outlines/index.js';
import { parseBookIndexPageMap, type BookIndexPageMap } from '../book-index/index.js';
import { parseBookBotEdit, type BookBotEditCard } from './edit.js';
import { BOOK_BOT_TOOL_LIMIT, parseBookBotToolActivity, type BookBotToolActivity } from './toolActivity.js';
import { parseBookBotTranscriptPart, type BookBotTranscriptPart } from './transcript.js';

export const BOOK_BOT_PATH = '/api/book-bot';
export const BOOK_BOT_SESSIONS = '/sessions';
export const BOOK_BOT_TURNS = '/turns';
export const BOOK_BOT_EDITS = '/edits';
export const BOOK_BOT_QUESTION_LIMIT = 4000;
export const BOOK_BOT_IMAGE_LIMIT = 3;
export const BOOK_BOT_IMAGE_BYTES = 3 * 1024 * 1024;
export const BOOK_BOT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type BookBotImage = { name: string; mimeType: typeof BOOK_BOT_IMAGE_TYPES[number]; base64: string };
export const BOOK_BOT_ID = BOOK_COMMENT_ID;
export const BOOK_BOT_STREAM_TYPE = 'text/event-stream';
export const BOOK_BOT_PROGRESS_HEADER = 'X-PDFit-Bot-Progress';
export const BOOK_BOT_PROGRESS_VERSION = '5';
export const BOOK_BOT_MIN_CONTEXT_TOKENS = 16_384;
export const BOOK_BOT_MAX_CONTEXT_TOKENS = 2_097_152;

export type BookBotUsage = {
  used: number;
  limit: number;
  source: 'model' | 'estimate' | 'history' | 'empty';
};

function parseUsage(value: unknown): BookBotUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const { used, limit, source } = value as Record<string, unknown>;
  if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0 || !isBookBotContextTokens(limit)) return;
  if (source === 'model' || source === 'estimate' || source === 'history' || (source === 'empty' && used === 0)) {
    return { used, limit, source };
  }
}

export type BookBotProgress =
  | { phase: 'preparing' | 'queued' | 'analyzing' | 'loadingPages' | 'thinking' | 'saving' }
  | { phase: 'generating'; usage?: BookBotUsage }
  | { phase: 'clips' | 'history' | 'evidence'; completed: number; total: number };

export type BookBotBook = CommentBook;

export interface BookBotSessionSummary {
  id: string;
  title: string | null;
  createdAt: string;
}

export interface BookBotTurn {
  usage?: BookBotUsage;
  scanNotice?: { page: number; ok: boolean };
  id: string;
  question: string;
  answer: string;
  pageMap?: BookIndexPageMap;
  imageNames?: string[];
  edit?: BookBotEditCard;
  tools?: BookBotToolActivity[];
  parts?: BookBotTranscriptPart[];
}

export function lastBookBotUsage(turns: BookBotTurn[]): BookBotUsage | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].usage) return turns[i].usage;
  }
}

export interface BookBotSession extends BookBotSessionSummary {
  turns: BookBotTurn[];
}

export interface BookBotSessionsPayload {
  sessions: BookBotSessionSummary[];
}

export interface BookBotSessionPayload {
  usage?: BookBotUsage;
  session: BookBotSession | null;
  context?: BookBotContext;
}

export interface BookBotContext {
  title: string;
  outline: BookOutlineEntry[] | null;
}

export type BookBotStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'part'; part: BookBotTranscriptPart }
  | ({ type: 'tool' } & BookBotToolActivity)
  | ({ type: 'progress' } & BookBotProgress)
  | { type: 'saved'; session: BookBotSessionSummary; turn: BookBotTurn; revision: number; partsDeferred?: true }
  | { type: 'error'; status: 409 | 422 | 500 | 502 };

export interface BookBotQuestion {
  sessionId: string | null;
  turnId: string;
  revision: number;
  question: string;
  language?: string;
  idea?: true;
  embeddedOutline?: BookOutlineEntry[];
  images?: BookBotImage[];
  currentPage?: number;
  viewer?: Record<string, string | number | boolean>;
  selectedText?: string;
}

function parseViewer(value: unknown): BookBotQuestion['viewer'] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = new Set(['page', 'pageCount', 'zoom', 'fit', 'layout', 'continuous', 'coverAlone', 'deskew', 'background',
    'invert', 'brightness', 'contrast', 'saturation', 'grayscale', 'sepia', 'gamma', 'canvas', 'tool', 'canUndo', 'canRedo']);
  const entries = Object.entries(value);
  if (entries.some(([key, item]) => !keys.has(key) ||
    !(typeof item === 'number' && Number.isFinite(item) || typeof item === 'boolean' ||
      typeof item === 'string' && item.length <= 50 && !item.includes('\0')))) return null;
  return Object.fromEntries(entries);
}

export function isBookBotImageType(value: unknown): value is BookBotImage['mimeType'] {
  return BOOK_BOT_IMAGE_TYPES.some((type) => type === value);
}

function validImageName(name: unknown): name is string {
  return typeof name === 'string' && name.trim().length > 0 && name.length <= 200 && !name.includes('\0');
}

function parseImages(value: unknown): BookBotImage[] | null {
  if (!Array.isArray(value) || value.length > BOOK_BOT_IMAGE_LIMIT) return null;
  const images: BookBotImage[] = [];
  for (const image of value) {
    if (!image || typeof image !== 'object') return null;
    const { name, mimeType, base64 } = image;
    if (!validImageName(name) || !isBookBotImageType(mimeType) || typeof base64 !== 'string' ||
      !base64.length || base64.length > Math.ceil(BOOK_BOT_IMAGE_BYTES / 3) * 4 ||
      base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
    images.push({ name, mimeType, base64 });
  }
  return images;
}

export function parseBookBotBook(value: unknown): BookBotBook | null {
  const book = parseCommentBook(value);
  return book && book.folder.length <= 1024 && book.filename.length <= 1024 &&
    isLibraryFolderPath(book.folder) && !/[/\\]/.test(book.filename) && /\.pdf$/i.test(book.filename) ? book : null;
}

export function parseBookBotQuestion(value: unknown): BookBotQuestion | null {
  if (!value || typeof value !== 'object') return null;
  const { sessionId, turnId, revision, question, language, idea, embeddedOutline, images, currentPage, viewer, selectedText } = value as Record<string, unknown>;
  if (sessionId !== null && (typeof sessionId !== 'string' || !BOOK_BOT_ID.test(sessionId))) return null;
  if (typeof turnId !== 'string' || !BOOK_BOT_ID.test(turnId) || typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) || revision < 0 || (sessionId === null && revision !== 0) ||
    typeof question !== 'string' || question.length > BOOK_BOT_QUESTION_LIMIT || question.includes('\0') ||
    (language !== undefined && (typeof language !== 'string' || !/^[a-z]{2}$/.test(language)))) return null;
  const outline = embeddedOutline === undefined ? undefined : parseBookOutlineEntries(embeddedOutline);
  const attachments = images === undefined ? undefined : parseImages(images);
  const state = viewer === undefined ? undefined : parseViewer(viewer);
  if (outline === null || attachments === null || state === null || (!question.trim() && !attachments?.length) ||
    (idea !== undefined && (idea !== true || !currentPage || attachments?.length || state || selectedText !== undefined)) ||
    (selectedText !== undefined && (typeof selectedText !== 'string' || selectedText.length > 32_000 || selectedText.includes('\0'))) ||
    (currentPage !== undefined && (typeof currentPage !== 'number' || !Number.isSafeInteger(currentPage) || currentPage < 1 || currentPage > 2_147_483_647))) return null;
  return { sessionId: sessionId?.toLowerCase() ?? null, turnId: turnId.toLowerCase(), revision, question: question.trim(),
    ...(language !== undefined && { language }), ...(idea === true && { idea }),
    embeddedOutline: outline, images: attachments, currentPage, viewer: state, selectedText };
}

function parseSummary(value: unknown): BookBotSessionSummary | null {
  if (!value || typeof value !== 'object') return null;
  const { id, title, createdAt } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !BOOK_BOT_ID.test(id) || (title !== null && typeof title !== 'string') ||
    typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) return null;
  return { id, title, createdAt };
}

function parseTurn(value: unknown): BookBotTurn | null {
  if (!value || typeof value !== 'object') return null;
  const { id, question, answer, pageMap, edit, imageNames, tools, parts, scanNotice } = value as Record<string, unknown>;
  const usage = parseUsage('usage' in value ? value.usage : undefined);
  const mapping = parseBookIndexPageMap(pageMap);
  const card = edit && typeof edit === 'object' && 'change' in edit ? parseBookBotEdit(edit.change) : null;
  const activity = Array.isArray(tools) && tools.length <= BOOK_BOT_TOOL_LIMIT
    ? tools.map(parseBookBotToolActivity).filter((row): row is BookBotToolActivity => !!row && row.status !== 'running') : [];
  const transcript = Array.isArray(parts) ? parts.map(parseBookBotTranscriptPart) : [];
  return typeof id === 'string' && BOOK_BOT_ID.test(id) && typeof question === 'string' && typeof answer === 'string'
    ? { id, question, answer, ...(usage && { usage }), ...(mapping && { pageMap: mapping }),
      ...(scanNotice && typeof scanNotice === 'object' && 'page' in scanNotice && typeof scanNotice.page === 'number' &&
        'ok' in scanNotice && typeof scanNotice.ok === 'boolean' ? { scanNotice: { page: scanNotice.page, ok: scanNotice.ok } } : {}),
      ...(card && typeof edit === 'object' && edit !== null && { edit: { change: card, applied: 'applied' in edit && edit.applied === true,
        ...('viewerRevision' in edit && typeof edit.viewerRevision === 'string' && /^[\w-]{1,200}$/.test(edit.viewerRevision) && { viewerRevision: edit.viewerRevision }),
        ...('savePending' in edit && edit.savePending === true && { savePending: true }) } }),
      ...(activity.length > 0 && { tools: activity }),
      ...(transcript.length > 0 && transcript.every((part, at) => part !== null &&
        (at === 0 || part.index > (transcript[at - 1]?.index ?? -1))) && { parts: transcript as BookBotTranscriptPart[] }),
      ...(Array.isArray(imageNames) && imageNames.length <= BOOK_BOT_IMAGE_LIMIT && imageNames.every(validImageName) && { imageNames }) } : null;
}

export function parseBookBotSessions(value: unknown): BookBotSessionsPayload | null {
  if (!value || typeof value !== 'object' || !('sessions' in value) || !Array.isArray(value.sessions)) return null;
  const sessions = value.sessions.map(parseSummary);
  return sessions.every((session) => session !== null) ? { sessions } : null;
}

export function parseBookBotSession(value: unknown): BookBotSessionPayload | null {
  if (!value || typeof value !== 'object' || !('session' in value)) return null;
  let context: BookBotContext | undefined;
  if ('context' in value && value.context !== undefined) {
    const entry = value.context;
    if (!entry || typeof entry !== 'object' || !('title' in entry) || typeof entry.title !== 'string' || !('outline' in entry)) return null;
    const outline = entry.outline === null ? null : parseBookOutlineEntries(entry.outline, { allowEmpty: true });
    if (outline === null && entry.outline !== null) return null;
    context = { title: entry.title, outline };
  }
  const entry = value.session;
  const usage = parseUsage('usage' in value ? value.usage : undefined);
  const metadata = { ...(usage && { usage }), ...(context && { context }) };
  if (entry === null) return { session: null, ...metadata };
  const summary = parseSummary(entry);
  if (!summary || !entry || typeof entry !== 'object' || !('turns' in entry) || !Array.isArray(entry.turns)) return null;
  const turns: BookBotTurn[] = [];
  for (const row of entry.turns) {
    const turn = parseTurn(row);
    if (!turn) return null;
    turns.push(turn);
  }
  return { session: { ...summary, turns }, ...metadata };
}

export function parseBookBotStreamEvent(value: unknown): BookBotStreamEvent | null {
  if (!value || typeof value !== 'object' || !('type' in value)) return null;
  if (value.type === 'tool') {
    const activity = parseBookBotToolActivity(value);
    return activity && { type: 'tool', ...activity };
  }
  if (value.type === 'part' && 'part' in value) {
    const part = parseBookBotTranscriptPart(value.part);
    return part && { type: 'part', part };
  }
  if (value.type === 'delta' && 'text' in value && typeof value.text === 'string') {
    return { type: 'delta', text: value.text };
  }
  if (value.type === 'progress' && 'phase' in value) {
    const { phase } = value;
    if (phase === 'generating' && 'usage' in value) {
      const usage = parseUsage(value.usage);
      if (usage) return { type: 'progress', phase, usage };
    }
    if (phase === 'preparing' || phase === 'queued' || phase === 'analyzing' || phase === 'loadingPages' ||
      phase === 'generating' || phase === 'thinking' || phase === 'saving') {
      return { type: 'progress', phase };
    }
    if ((phase === 'clips' || phase === 'history' || phase === 'evidence') &&
      'completed' in value && typeof value.completed === 'number' && Number.isSafeInteger(value.completed) &&
      'total' in value && typeof value.total === 'number' && Number.isSafeInteger(value.total) &&
      value.total > 0 && value.completed >= 0 && value.completed <= value.total) {
      return { type: 'progress', phase, completed: value.completed, total: value.total };
    }
  }
  if (value.type === 'saved') {
    const session = 'session' in value ? parseSummary(value.session) : null;
    const turn = 'turn' in value ? parseTurn(value.turn) : null;
    const revision = 'revision' in value ? value.revision : null;
    return session && turn && typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0
      ? { type: 'saved', session, turn, revision, ...('partsDeferred' in value && value.partsDeferred === true && { partsDeferred: true }) } : null;
  }
  if (value.type === 'error' && 'status' in value && (value.status === 409 || value.status === 422 || value.status === 500 || value.status === 502)) {
    return { type: 'error', status: value.status };
  }
  return null;
}

export function isBookBotContextTokens(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= BOOK_BOT_MIN_CONTEXT_TOKENS && value <= BOOK_BOT_MAX_CONTEXT_TOKENS;
}
