import type { Pool } from 'pg';
import type { Bot2Activity, Bot2Command, Bot2Context, Bot2ModelRound, Bot2Turn } from '../common/protocol/bot2/index.js';
import type { DirectOperation } from './directOperations.js';

export type Bot2ModelToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type Bot2ModelMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | { type: 'text'; text: string }[] | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];
  tool_calls?: Bot2ModelToolCall[];
  tool_call_id?: string;
};

export type Bot2ModelTool = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type Bot2ModelRouting = { endpointKey: string; relaySession: string };
export type Bot2Completion = { content: string; toolCalls: Bot2ModelToolCall[];
  routing?: Bot2ModelRouting; metrics?: Partial<Pick<Bot2ModelRound, 'queueMs' | 'firstTokenMs' | 'promptTokens' | 'cachedTokens' | 'completionTokens' | 'backend' | 'model' | 'affinity' | 'relayRef'>> };
export type Bot2Media = { bytes: Buffer; mimeType: string };

export interface Bot2RouterOptions {
  readSavedPages?: (book: { folder: string; filename: string }, revision: string, indices: number[],
    sourceRevision?: string) => Promise<{ pages: Array<{ text: string } | null>; sourceRevision: string }>;
  pool: Pool;
  viewerSignal?: (request: import('express').Request) => AbortSignal | undefined;
  complete: (messages: Bot2ModelMessage[], tools: Bot2ModelTool[], signal: AbortSignal, progress?: (activity: Bot2Activity['phase'], prefill?: Bot2Activity['prefill']) => void, routing?: Bot2ModelRouting, stream?: (delta: string) => void, sessionId?: string, question?: string) => Promise<Bot2Completion>;
  generateImage?: (prompt: string, signal: AbortSignal) => Promise<Bot2Media>;
  synthesizeAudio?: (text: string, signal: AbortSignal) => Promise<Bot2Media>;
  searchBook?: (book: NonNullable<Bot2Context['book']>, query: string, signal: AbortSignal) => Promise<unknown>;
  searchLibrary?: (query: string, signal: AbortSignal) => Promise<unknown>;
  searchWeb?: (query: string, signal: AbortSignal) => Promise<unknown>;
  resolveExternalTools?: () => Promise<{ tools: Bot2ModelTool[]; invoke: (name: string, args: Record<string, unknown>) => Promise<unknown> } | undefined>;
  manageContext?: (state: RunState, tools: Bot2ModelTool[], limit: number, signal: AbortSignal,
    phase: 'input' | 'tools' | 'answer' | 'direct', metrics: Bot2Completion['metrics'], screen: string,
    onCompact: () => void) => Promise<(messages: Bot2ModelMessage[]) => number>;
  contextTokens?: () => Promise<number | undefined>;
}

export type RunState = {
  previousDiagram?: Bot2Turn['artifacts'][number];
  diagramSaved?: boolean;
  commentWrites?: Record<string, string>;
  unverified?: { id: string; folder: string | null; filename: string | null; body: string; diagramId?: string; consumer?: string };
  turn: Bot2Turn;
  context: Bot2Context;
  messages: Bot2ModelMessage[];
  calls: Bot2ModelToolCall[];
  pending?: { command: Bot2Command; toolCallId: string; issuedAt: number; delivered?: boolean; started?: boolean; consumerId?: string };
  owner?: string;
  receiptDigests?: Record<string, string>;
  lastModelInput?: { toolset: string; messages: { hash: string; length: number }[] };
  modelRouting?: Bot2ModelRouting;
  directOperation?: DirectOperation;
  deferredOutline?: { toolCallId: string; stepId: string; jobId: string; args: Record<string, unknown>; nextCheckAt: number; mode: 'status' | 'align'; previousResult: unknown };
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
  pendingImages: { mimeType: string; imageBase64: string; page: number | undefined }[];
  pendingJobs: { stepId: string; kind: 'ocr' | 'clip' | 'bookstore' | 'drive'; id: string; book?: Bot2Context['book'];
    desiredStatus?: 'cancelled'; accounts?: string[]; issuedAt: number }[];
  attemptKeys: Record<string, string>;
  recoveredSteps: string[];
  batchStart?: number;
  rejectedTargets?: Record<string, string>;
  outlineRepairs?: { stepIds: string[]; keys: string[] };
  documentChanged?: boolean;
  declinedActions?: string[];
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
