import type { AiModelQueue } from '../services/aiModelQueue.js';
import type { RoboLesson, RoboMessage } from '../../common/protocol/book-bot/robo.js';
import type {
  RoboEventInput, RoboGuide, RoboGuideInput, RoboGuideScope, RoboGuideTarget, RoboQuizForm, RoboReason,
} from '../../common/protocol/book-bot/roboFeedback.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';

export type BookBotPageRange = { first: number; last: number | null };
export type BookBotPage = { page: number; text: string };
export type BookBotClip = { id: string; page: number; createdAt: string; ocr: string | null; comment: string | null; imageDescription: string | null };
export type BookBotComment = { id: string; body: string; createdAt: string; source?: 'robo' };
/** Saved page text used to rebuild an outline. */
export type SavedPageReader = { pages(book: BookBotBook, ranges: BookBotPageRange[]): Promise<BookBotPage[]> };

/** How a bubble was made. Stored as JSON: a new robot feature adds its own optional fields. */
export type RoboMeta = {
  lesson?: RoboLesson;
  voice?: 'notice' | 'try' | 'play';
  /** Verbatim source phrase the bubble rests on. */
  clue?: string;
  /** Guides the writer reported keeping. */
  used?: string[];
  level?: 1 | 2 | 3;
  form?: RoboQuizForm;
  /** Quiz message this one asks again. */
  retryOf?: string;
  /** Condition each trap misses, aligned with quiz.choices; null at the correct choice. */
  missed?: (string | null)[];
};
export type RoboDraft = { text: string; quiz?: RoboMessage['quiz']; meta: RoboMeta };
/** Generation also needs dismissed bubbles, so that a removed topic does not come back. */
export type RoboTurn = RoboMessage & { meta: RoboMeta; dismissed: boolean };

/** One quiz the reader has had on screen, oldest first in `quizTrials`. */
export type RoboQuizTrial = {
  id: string; page: number; text: string; clue?: string; level: 1 | 2 | 3; form: RoboQuizForm; retryOf?: string;
  correct: number; choices: string[]; missed?: (string | null)[];
  /** First choice, or null when the quiz left the screen unanswered. */
  first: number | null;
  /** Dismissed, or already asked again. Never asked again. */
  retired: boolean;
  reasons: RoboReason[];
};

/** A reader action outside the bubble. `key` makes the import idempotent. */
export type RoboSignal = { key: string; type: 'noted' | 'asked'; text: string; at: string };
export type RoboLoggedEvent = {
  id: string; type: string; detail: Record<string, unknown>; at: string;
  book: BookBotBook; title: string;
  /** False for an event an earlier reflection already read. */
  fresh: boolean;
  message: { id: string; kind: string; text: string; quiz?: RoboMessage['quiz']; meta: RoboMeta } | null;
};
export type RoboGuideRow = RoboGuide & { book: BookBotBook | null; events: string[] };
export type RoboReflectionBatch = {
  claim: string; events: RoboLoggedEvent[]; guides: RoboGuideRow[];
  /** Lines the reader deleted. The model must not bring them back. */
  banned: string[];
};
export type RoboGuideChange =
  | { op: 'add'; scope: RoboGuideScope; book: BookBotBook | null; when: RoboGuideTarget; do: string; why: string; events: string[] }
  | { op: 'revise'; id: string; scope: RoboGuideScope; book: BookBotBook | null; do: string; why: string; events: string[] }
  | { op: 'remove'; id: string; why: string; events: string[] };

export interface RoboFeedbackStore {
  /** Returns how many events were new. Unknown messages and repeated keys are ignored. */
  record(book: BookBotBook, events: RoboEventInput[]): Promise<number>;
  importSignals(book: BookBotBook, signals: RoboSignal[]): Promise<void>;
  quizTrials(book: BookBotBook, limit: number): Promise<RoboQuizTrial[]>;
  /** Lines for this book first, then the ones about the reader. */
  guides(book: BookBotBook): Promise<RoboGuide[]>;
  addGuide(book: BookBotBook, input: RoboGuideInput): Promise<void>;
  /** False when the line does not exist. The line then belongs to the reader. */
  updateGuide(id: string, input: Pick<RoboGuideInput, 'do' | 'when'>): Promise<boolean>;
  removeGuide(id: string): Promise<boolean>;
  status(): Promise<{ pending: number; urgent: boolean; reflecting: boolean; reflectedAt: string | null; language: string | null }>;
  /** Claims the account's single reflection slot. Null when another run holds it or nothing is new. `language` is kept as the last run's language. */
  claim(language?: string): Promise<RoboReflectionBatch | null>;
  /** Applies changes, marks the batch read and frees the slot in one transaction. False if the claim was lost. */
  apply(batch: RoboReflectionBatch, changes: RoboGuideChange[]): Promise<boolean>;
  /** Frees the slot after a failure. The events stay fresh. */
  release(claim: string): Promise<void>;
}

export interface BookBotStore {
  robo: {
    /** Bubbles the reader can still see, newest first, with their current rating. */
    latest(book: BookBotBook, limit: number, before?: string): Promise<RoboMessage[]>;
    recent(book: BookBotBook, limit: number): Promise<RoboTurn[]>;
    save(book: BookBotBook, page: number, draft: RoboDraft): Promise<RoboMessage>;
    excerpts(book: BookBotBook, page: number, anchor: number): Promise<BookBotPage[]>;
  };
  feedback: RoboFeedbackStore;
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
