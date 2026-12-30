export const BOT2_PATH = '/api/bot2';

export type Bot2Book = { folder: string; filename: string; driveFileId?: string };
export type Bot2Surface = 'viewer' | 'library';
export type Bot2Context = {
  tabId: string;
  surface: Bot2Surface;
  book?: Bot2Book;
  page?: number;
  pageCount?: number;
  revision?: string;
  selection?: string;
  viewer?: Record<string, unknown>;
  outline?: unknown;
  location?: string;
  /** Saved OCR of the current page, so the common page questions need no read round. */
  pageText?: string;
};

export type Bot2ActionKind = 'read' | 'change' | 'viewer' | 'job';
export type Bot2ReceiptStatus = 'done' | 'failed' | 'pending' | 'unknown';
export type Bot2Command = {
  id: string;
  action: string;
  args: Record<string, unknown>;
  kind: Bot2ActionKind;
  label: string;
  diagram?: Bot2Artifact;
};
export type Bot2Receipt = { commandId: string; status: Bot2ReceiptStatus; data?: unknown; message?: string };
export type Bot2Artifact = { id: string; kind: 'quiz' | 'diagram' | 'image' | 'audio'; title: string; data: unknown };
export type Bot2StepLog = { id: string; action: string; label: string; status: 'running' | Bot2ReceiptStatus; message?: string; partial?: boolean; recovered?: 'retry' | 'optional' | 'declined' | 'duplicate' };
export type Bot2ModelRound = { number: number; elapsedMs: number; queueMs?: number; firstTokenMs?: number;
  promptTokens?: number; cachedTokens?: number; completionTokens?: number; backend?: string; model?: string;
  toolset?: string; affinity?: boolean; relayRef?: string; inputCharacters: number; sharedPrefixCharacters?: number; toolCalls: number };
export type Bot2Activity = { phase: 'compacting' | 'queued' | 'generating' | 'tool' | 'browser' | 'waiting_job'; startedAt: number; label?: string; elapsedMs?: number; prefill?: 'waiting' | number };
const interruptionReasons = ['worker_expired', 'worker_lost', 'browser_unclaimed', 'browser_unstarted', 'browser_result', 'legacy'] as const;
export type Bot2Interruption = { reason: typeof interruptionReasons[number]; round?: number };
export type Bot2Turn = {
  interruption?: Bot2Interruption;
  id: string;
  question: string;
  images?: { id: string; name: string }[];
  uploads?: Bot2Upload[];
  answer: string;
  status: 'running' | 'complete' | 'failed' | 'cancelled' | 'incomplete';
  steps: Bot2StepLog[];
  artifacts: Bot2Artifact[];
  contextUsage?: { used: number; limit: number; estimated: boolean; compactions: number; failed?: boolean };
  rounds?: Bot2ModelRound[];
  activity?: Bot2Activity;
  executionMode?: 'direct';
};
export type Bot2Session = { id: string; title: string; turns: Bot2Turn[]; updatedAt: string };
export type Bot2SessionSummary = Pick<Bot2Session, 'id' | 'title' | 'updatedAt'>;
export type Bot2Step = { session: Bot2Session; command?: Bot2Command; connection?: 'owner' | 'observer'; cursor?: string };
export type Bot2Image = { name: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; base64: string };
export type Bot2Upload = { name: string; size: number };
export type Bot2Start = { sessionId?: string; turnId: string; question: string; context: Bot2Context; images?: Bot2Image[]; uploads?: Bot2Upload[] };
export type Bot2ReceiptRequest = { context: Bot2Context; receipt: Bot2Receipt };

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function summarizeBot2Outline(value: unknown, offset = 0, limit = 5): unknown {
  if (!isRecord(value)) return value;
  const { entries, ...metadata } = value;
  if (!Array.isArray(entries)) return metadata;
  // A previously paged response retains the authoritative whole-outline counts.
  if (Number.isSafeInteger(metadata.total) && Number.isSafeInteger(metadata.offset)) return value;
  const linked = entries.filter(entry => isRecord(entry) && Number.isInteger(entry.page) && Number(entry.page) > 0).length;
  const rows = entries.slice(offset, offset + limit);
  return { ...metadata, total: entries.length, linked, unlinked: entries.length - linked, offset, limit, entries: rows,
    nextOffset: offset + rows.length < entries.length ? offset + rows.length : null };
}
export const BOT2_PAGE_TEXT_LIMIT = 12000;
export function compactBot2Context(context: Bot2Context): Bot2Context {
  return { ...context, ...(context.outline !== undefined && { outline: summarizeBot2Outline(context.outline) }) };
}
export const isBot2Id = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && !value.includes('\0');
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const nonnegative = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function parseBot2Context(value: unknown): Bot2Context | null {
  if (!isRecord(value) || !isBot2Id(value.tabId) || (value.surface !== 'viewer' && value.surface !== 'library')) return null;
  const { tabId, surface, book, page, pageCount, revision, selection, viewer, outline, location, pageText } = value;
  if (book !== undefined && (!isRecord(book) || !text(book.folder, 1024) || !text(book.filename, 500) ||
      (book.driveFileId !== undefined && !text(book.driveFileId, 1024)))) return null;
  if (page !== undefined && !positive(page) || pageCount !== undefined && !positive(pageCount) ||
      revision !== undefined && !text(revision, 300) || selection !== undefined && !text(selection, 32000) ||
      viewer !== undefined && !isRecord(viewer) || location !== undefined && !text(location, 2048) || pageText !== undefined && !text(pageText, BOT2_PAGE_TEXT_LIMIT)) return null;
  const target = book as Bot2Book | undefined;
  return { tabId, surface, ...(target && { book: { folder: target.folder, filename: target.filename, ...(target.driveFileId && { driveFileId: target.driveFileId }) } }), ...(page && { page }), ...(pageCount && { pageCount }),
    ...(revision !== undefined && { revision }), ...(selection !== undefined && { selection }), ...(viewer && { viewer }),
    ...(outline !== undefined && { outline }), ...(location !== undefined && { location }), ...(pageText !== undefined && { pageText }) };
}

function validUploads(uploads: unknown): uploads is Bot2Upload[] {
  return Array.isArray(uploads) && uploads.length <= 3 && uploads.every(file => isRecord(file) &&
    text(file.name, 500) && /\.pdf$/i.test(file.name) && !/[/\\]/.test(file.name) && positive(file.size));
}

export function parseBot2Start(value: unknown): Bot2Start | null {
  if (!isRecord(value) || !isBot2Id(value.turnId) || value.sessionId !== undefined && !isBot2Id(value.sessionId) ||
      !text(value.question, 32000)) return null;
  const images = value.images;
  if (images !== undefined && (!Array.isArray(images) || images.length > 3 || images.some(image => !isRecord(image) ||
    !text(image.name, 200) || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType as string) ||
    typeof image.base64 !== 'string' || !image.base64.length || image.base64.length > 4_000_000 || image.base64.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(image.base64)))) return null;
  if (!value.question.trim() && !images?.length) return null;
  const uploads = value.uploads;
  if (uploads !== undefined && !validUploads(uploads)) return null;
  const context = parseBot2Context(value.context);
  return context ? { turnId: value.turnId, question: value.question.trim(), context, ...(value.sessionId && { sessionId: value.sessionId }),
    ...(images?.length && { images: (images as Bot2Image[]).map(({ name, mimeType, base64 }) => ({ name, mimeType, base64 })) }),
    ...(uploads?.length && { uploads: (uploads as Bot2Upload[]).map(({ name, size }) => ({ name, size })) }) } : null;
}

export function parseBot2Receipt(value: unknown): Bot2Receipt | null {
  if (!isRecord(value) || !isBot2Id(value.commandId) || !['done', 'failed', 'pending', 'unknown'].includes(value.status as string) ||
      (value.message !== undefined && !text(value.message, 4096))) return null;
  return { commandId: value.commandId, status: value.status as Bot2ReceiptStatus,
    ...(value.data !== undefined && { data: value.data }), ...(value.message !== undefined && { message: value.message }) };
}

export function parseBot2ReceiptRequest(value: unknown): Bot2ReceiptRequest | null {
  if (!isRecord(value)) return null;
  const context = parseBot2Context(value.context);
  const receipt = parseBot2Receipt(value.receipt);
  return context && receipt ? { context, receipt } : null;
}

export function parseBot2Session(value: unknown): Bot2Session | null {
  if (!isRecord(value) || !isBot2Id(value.id) || !text(value.title, 32000) || !Array.isArray(value.turns) ||
      !text(value.updatedAt, 100)) return null;
  for (const turn of value.turns) {
    if (!isRecord(turn) || !isBot2Id(turn.id) || typeof turn.question !== 'string' || typeof turn.answer !== 'string' ||
        !['running', 'complete', 'failed', 'cancelled', 'incomplete'].includes(turn.status as string) ||
        !Array.isArray(turn.steps) || !Array.isArray(turn.artifacts)) return null;
    if (turn.images !== undefined && (!Array.isArray(turn.images) || turn.images.length > 3 ||
        turn.images.some(image => !isRecord(image) || !isBot2Id(image.id) || !text(image.name, 200)))) return null;
    const usage = turn.contextUsage;
    if (usage !== undefined && (!isRecord(usage) || !nonnegative(usage.used) || !positive(usage.limit) ||
        !nonnegative(usage.compactions) || typeof usage.estimated !== 'boolean' ||
        usage.failed !== undefined && typeof usage.failed !== 'boolean')) return null;
    if (turn.uploads !== undefined && !validUploads(turn.uploads)) return null;
    const interruption = turn.interruption;
    if (interruption !== undefined && (!isRecord(interruption) || turn.status !== 'incomplete' ||
        !interruptionReasons.some(reason => reason === interruption.reason) ||
        interruption.round !== undefined && !positive(interruption.round))) return null;
    if (turn.activity !== undefined && (!isRecord(turn.activity) || !['compacting', 'queued', 'generating', 'tool', 'browser', 'waiting_job'].includes(String(turn.activity.phase)) ||
        !nonnegative(turn.activity.startedAt) ||
        turn.activity.elapsedMs !== undefined && !nonnegative(turn.activity.elapsedMs) ||
        turn.activity.prefill !== undefined && (turn.activity.phase !== 'generating' ||
          turn.activity.prefill !== 'waiting' && (!nonnegative(turn.activity.prefill) || turn.activity.prefill > 100)) ||
        turn.activity.label !== undefined && !text(turn.activity.label, 500))) return null;
    if (turn.rounds !== undefined && (!Array.isArray(turn.rounds) || !turn.rounds.every(round => isRecord(round) && positive(round.number) && nonnegative(round.elapsedMs) &&
        nonnegative(round.inputCharacters) && nonnegative(round.toolCalls) && ['queueMs', 'firstTokenMs', 'promptTokens', 'cachedTokens', 'completionTokens', 'sharedPrefixCharacters']
          .every(key => round[key] === undefined || nonnegative(round[key])) && (round.affinity === undefined || typeof round.affinity === 'boolean') &&
          ['backend', 'model', 'toolset', 'relayRef'].every(key => round[key] === undefined || text(round[key], 500))))) return null;
    for (const step of turn.steps) {
      if (!isRecord(step) || !text(step.id, 256) || !text(step.action, 256) || !text(step.label, 500) ||
          !['running', 'done', 'failed', 'pending', 'unknown'].includes(step.status as string) ||
          (step.partial !== undefined && typeof step.partial !== 'boolean') ||
          (step.recovered !== undefined && !['retry', 'optional', 'declined', 'duplicate'].includes(step.recovered as string)) ||
          (step.message !== undefined && !text(step.message, 8000))) return null;
    }
    for (const artifact of turn.artifacts) {
      if (!isRecord(artifact) || !isBot2Id(artifact.id) || !text(artifact.title, 500) ||
          !['quiz', 'diagram', 'image', 'audio'].includes(artifact.kind as string)) return null;
    }
  }
  return value as Bot2Session;
}

export function parseBot2Step(value: unknown): Bot2Step | null {
  if (!isRecord(value)) return null;
  const session = parseBot2Session(value.session);
  if (!session) return null;
  const command = value.command;
  if (command !== undefined && (!isRecord(command) || !isBot2Id(command.id) || !text(command.action, 256) ||
      !text(command.label, 500) || !isRecord(command.args) || !['read', 'change', 'viewer', 'job'].includes(command.kind as string))) return null;
  return { session, ...(command && { command: command as Bot2Command }),
    ...(value.connection === 'owner' || value.connection === 'observer' ? { connection: value.connection } : {}),
    ...(typeof value.cursor === 'string' ? { cursor: value.cursor } : {}) };
}
