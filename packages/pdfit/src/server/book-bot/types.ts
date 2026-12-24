import type { AiModelQueue } from '../services/aiModelQueue.js';
import type { RoboMessage } from '../../common/protocol/book-bot/robo.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';

export type BookBotPageRange = { first: number; last: number | null };
export type BookBotPage = { page: number; text: string };
export type BookBotClip = { id: string; page: number; createdAt: string; ocr: string | null; comment: string | null; imageDescription: string | null };
export type BookBotComment = { id: string; body: string; createdAt: string };
/** Saved page text used to rebuild an outline. */
export type SavedPageReader = { pages(book: BookBotBook, ranges: BookBotPageRange[]): Promise<BookBotPage[]> };

export interface BookBotStore {
  robo: {
    latest(book: BookBotBook, limit: number, before?: string): Promise<RoboMessage[]>;
    save(book: BookBotBook, page: number, text: string, quiz?: RoboMessage['quiz']): Promise<RoboMessage>;
    excerpts(book: BookBotBook, page: number, anchor: number): Promise<BookBotPage[]>;
  };
  source(book: BookBotBook): Promise<{ title: string; outline: BookOutlineEntry[] | null } | null>;
  clips(book: BookBotBook): Promise<BookBotClip[]>;
  comments(book: BookBotBook): Promise<BookBotComment[]>;
}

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
