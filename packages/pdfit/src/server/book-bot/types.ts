import type { AiModelQueue } from '../services/aiModelQueue.js';
import type { RoboMessage } from '../../common/protocol/book-bot/robo.js';
import type { BookBotBook, BookBotContext, BookBotSession, BookBotSessionSummary, BookBotTurn } from '../../common/protocol/book-bot/index.js';
import type { AiModelProgress } from '../../common/protocol/ai-model/index.js';
import type { SemanticSearchResult } from '../../common/protocol/embedding-search/index.js';
import type { PreparedBookBotEdit } from './edits.js';

export type BookBotVectorSearch =
  (book: BookBotBook, query: string, onProgress?: (phase: AiModelProgress) => void) => Promise<SemanticSearchResult>;
export type BookBotLibraryOcrSearch =
  (query: string, onProgress?: (phase: AiModelProgress) => void) => Promise<SemanticSearchResult>;
export type BookBotCatalogBook = Pick<BookBotBook, 'folder' | 'filename'> & { title: string };
export type BookBotRelatedBook = BookBotCatalogBook & { sharedTags: string[] };
export type BookBotPageRange = { first: number; last: number | null };
export type BookBotPage = { page: number; text: string };
export type BookBotClip = { id: string; page: number; createdAt: string; ocr: string | null; comment: string | null; imageDescription: string | null };
export type BookBotClipSummary = { id: string; page: number | null; createdAt: string; ocrStatus: string | null; hasComment: boolean };
export type BookBotComment = { id: string; body: string; createdAt: string };
export type BookBotHistoryPage = { page: number; tokens: number };
export type BookBotStoredTurn = Omit<BookBotTurn, 'edit'> & {
  outlineKeys?: string[]; addedPages?: BookBotHistoryPage[]; preparedEdit?: PreparedBookBotEdit;
  ideaPage?: number;
  autoApply?: boolean; editApplied?: boolean; imageFingerprint?: string;
};
export type BookBotHistorySummary = { through: number; text: string };
export type BookBotStoredSession = Omit<BookBotSession, 'turns'> & {
  turns: BookBotStoredTurn[];
  historySummary: BookBotHistorySummary | null;
};

export interface BookBotStore {
  robo?: {
    latest(book: BookBotBook, limit: number, before?: string): Promise<RoboMessage[]>;
    save(book: BookBotBook, page: number, text: string, quiz?: RoboMessage['quiz']): Promise<RoboMessage>;
    excerpts(book: BookBotBook, page: number, anchor: number): Promise<BookBotPage[]>;
  };
  scanJobs?: {
    enqueue(session: string, turn: string, page: number, revision: string, question: string, language?: string): Promise<BookBotScanJob>;
    pending(): Promise<BookBotScanJob[]>;
    completed(id: string, ok: boolean): Promise<void>;
    saveReply(session: string, id: string, reply: Partial<BookBotStoredTurn>): Promise<void>;
    finish(id: string): Promise<void>;
  };
  list(book: BookBotBook): Promise<BookBotSessionSummary[]>;
  get(book: BookBotBook, id?: string): Promise<BookBotStoredSession | null>;
  create(book: BookBotBook, id: string): Promise<BookBotStoredSession | null>;
  saveTurn(book: BookBotBook, sessionId: string | null, revision: number, turn: BookBotStoredTurn, title: string | null,
    historySummary: BookBotHistorySummary | null): Promise<BookBotStoredSession | null>;
  source(book: BookBotBook): Promise<BookBotContext | null>;
  relatedBooks(book: BookBotBook): Promise<BookBotRelatedBook[]>;
  findBooks(name: string, folder?: string): Promise<BookBotCatalogBook[]>;
  pages(book: BookBotBook, ranges: BookBotPageRange[]): Promise<BookBotPage[]>;
  clips(book: BookBotBook, ranges: BookBotPageRange[]): Promise<BookBotClip[]>;
  comments(book: BookBotBook): Promise<BookBotComment[]>;
  listClips?(book: BookBotBook, page: number | null, offset: number, limit: number): Promise<BookBotClipSummary[]>;
  markEditApplied?(book: BookBotBook, sessionId: string, turnId: string): Promise<void>;
}

export type BookBotScanJob = BookBotBook & { id: string; session: string; page: number; revision: string; question: string; language?: string | null; ok: boolean | null };

export interface BookBotModelConfig {
  baseUrl: string;
  model: string;
  headers?: Record<string, string>;
  requestQueue?: AiModelQueue;
  ocrConcurrency?: number;
  timeoutMs?: number;
  contextTokens?: number | null;
  preferences?: import('../../common/protocol/ai-model/index.js').ChatSettings;
}
