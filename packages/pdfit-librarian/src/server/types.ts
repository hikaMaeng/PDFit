import type { Pool } from 'pg';
import type { LibrarianActivity, LibrarianBook, LibrarianCommand, LibrarianContext, LibrarianModelRound, LibrarianTurn } from '../common/protocol/librarian/index.js';
import type { LibrarianCatalog } from './catalog.js';

export type LibrarianModelToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type LibrarianModelMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | { type: 'text'; text: string }[] | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];
  tool_calls?: LibrarianModelToolCall[];
  tool_call_id?: string;
};

export type LibrarianModelTool = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type LibrarianModelRouting = { endpointKey: string; relaySession: string };
export type LibrarianCompletion = { content: string; toolCalls: LibrarianModelToolCall[];
  routing?: LibrarianModelRouting; metrics?: Partial<Pick<LibrarianModelRound, 'queueMs' | 'firstTokenMs' | 'promptTokens' | 'cachedTokens' | 'completionTokens' | 'backend' | 'model' | 'affinity'>> };
export type LibrarianMedia = { bytes: Buffer; mimeType: string };

export interface LibrarianRouterOptions {
  pool: Pool;
  complete: (messages: LibrarianModelMessage[], tools: LibrarianModelTool[], signal: AbortSignal, progress?: (activity: LibrarianActivity['phase'], prefill?: LibrarianActivity['prefill']) => void, routing?: LibrarianModelRouting, stream?: (delta: string) => void, sessionId?: string, question?: string) => Promise<LibrarianCompletion>;
  catalog?: LibrarianCatalog;
  generateImage?: (prompt: string, signal: AbortSignal) => Promise<LibrarianMedia>;
  synthesizeAudio?: (text: string, signal: AbortSignal) => Promise<LibrarianMedia>;
  searchBook?: (book: LibrarianBook, query: string, signal: AbortSignal) => Promise<unknown>;
  searchLibrary?: (query: string, signal: AbortSignal) => Promise<unknown>;
  searchWeb?: (query: string, signal: AbortSignal) => Promise<unknown>;
  resolveExternalTools?: () => Promise<{ tools: LibrarianModelTool[]; invoke: (name: string, args: Record<string, unknown>) => Promise<unknown> } | undefined>;
  manageContext?: (state: RunState, tools: LibrarianModelTool[], limit: number, signal: AbortSignal,
    phase: 'input' | 'tools' | 'answer' | 'direct', metrics: LibrarianCompletion['metrics'], screen: string,
    onCompact: () => void) => Promise<(messages: LibrarianModelMessage[]) => number>;
  contextTokens?: () => Promise<number | undefined>;
}

export type RunState = {
  unverified?: { id: string; folder: string | null; filename: string | null; body: string; consumer?: string };
  turn: LibrarianTurn;
  context: LibrarianContext;
  messages: LibrarianModelMessage[];
  calls: LibrarianModelToolCall[];
  pending?: { command: LibrarianCommand; toolCallId: string; issuedAt: number; delivered?: boolean; started?: boolean; consumerId?: string };
  owner?: string;
  receiptDigests?: Record<string, string>;
  lastModelInput?: { toolset: string; messages: { hash: string; length: number }[] };
  modelRouting?: LibrarianModelRouting;
  evidenceRouting?: LibrarianModelRouting;
  modelRounds: number;
  historyCount: number;
  previousUsage?: { count: number; used: number };
  calibration?: { key: string; estimate: number; measured: number };
  parentTurn?: string;
  screenHash?: string;
  /** Digest of the immutable part of messages, persisted before each model request. */
  sent?: { count: number; hash: string };
  /** Full receipts for new tool results that needed paging on first transmission. */
  fullResults?: Record<number, string>;
  pendingJobs: { stepId: string; kind: 'ocr' | 'clip' | 'bookstore' | 'drive'; id: string; book?: LibrarianBook;
    desiredStatus?: 'cancelled'; accounts?: string[]; issuedAt: number }[];
  attemptKeys: Record<string, string>;
  recoveredSteps: string[];
  batchStart?: number;
  rejectedTargets?: Record<string, string>;
  blockedBooks?: Record<string, string>;
  /** Turn-scoped guards: actions the user refused, writes whose result is unknown, books changed one at a time. */
  declinedActions: string[];
  unknownWrites: string[];
  changedBooks: string[];
};

export type Run = {
  sessionId: string;
  lease: string | null;
  phase: 'processing' | 'waiting' | 'finished';
  state: RunState;
  expiresAt: Date;
  replayed?: boolean;
};
export type RunView = Omit<Run, 'state'> & { state: Pick<RunState, 'context' | 'turn' | 'pending'> };
