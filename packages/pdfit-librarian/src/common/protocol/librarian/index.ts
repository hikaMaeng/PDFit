export const LIBRARIAN_PATH = '/api/librarian';

export type LibrarianBook = { folder: string; filename: string; driveFileId?: string };
/** The librarian only runs on the library screen, so the context is the tab and where it is. */
export type LibrarianContext = { tabId: string; surface: 'library'; location?: string };

export type LibrarianActionKind = 'read' | 'change' | 'viewer' | 'job';
export type LibrarianReceiptStatus = 'done' | 'failed' | 'pending' | 'unknown';
export type LibrarianCommand = {
  id: string;
  action: string;
  args: Record<string, unknown>;
  kind: LibrarianActionKind;
  label: string;
};
/** `declined` marks a change the user refused, so that it is not attempted again. */
export type LibrarianReceipt = { commandId: string; status: LibrarianReceiptStatus; data?: unknown; message?: string; declined?: boolean };
export type LibrarianArtifact = { id: string; kind: 'quiz' | 'diagram' | 'image' | 'audio'; title: string; data: unknown };
export type LibrarianStepLog = { id: string; action: string; label: string; status: 'running' | LibrarianReceiptStatus; message?: string; partial?: boolean; recovered?: 'retry' | 'optional' | 'declined' | 'duplicate' };
export type LibrarianModelRound = { number: number; elapsedMs: number; queueMs?: number; firstTokenMs?: number;
  promptTokens?: number; cachedTokens?: number; completionTokens?: number; backend?: string; model?: string;
  toolset?: string; affinity?: boolean; inputCharacters: number; sharedPrefixCharacters?: number; toolCalls: number };
export type LibrarianActivity = { phase: 'compacting' | 'queued' | 'generating' | 'tool' | 'browser' | 'waiting_job'; startedAt: number; label?: string; elapsedMs?: number; prefill?: 'waiting' | number };
export type LibrarianTurn = {
  id: string;
  question: string;
  images?: { id: string; name: string }[];
  uploads?: LibrarianUpload[];
  answer: string;
  status: 'running' | 'complete' | 'failed' | 'cancelled' | 'incomplete';
  steps: LibrarianStepLog[];
  artifacts: LibrarianArtifact[];
  contextUsage?: { used: number; limit: number; estimated: boolean; compactions: number; failed?: boolean };
  rounds?: LibrarianModelRound[];
  activity?: LibrarianActivity;
};
export type LibrarianSession = { id: string; title: string; turns: LibrarianTurn[]; updatedAt: string };
export type LibrarianSessionSummary = Pick<LibrarianSession, 'id' | 'title' | 'updatedAt'>;
export type LibrarianStep = { session: LibrarianSession; command?: LibrarianCommand; connection?: 'owner' | 'observer'; cursor?: string };
export type LibrarianImage = { name: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; base64: string };
export type LibrarianUpload = { name: string; size: number };
export type LibrarianStart = { sessionId?: string; turnId: string; question: string; context: LibrarianContext; images?: LibrarianImage[]; uploads?: LibrarianUpload[] };
export type LibrarianReceiptRequest = { context: LibrarianContext; receipt: LibrarianReceipt };

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const isLibrarianId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && !value.includes('\0');
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const nonnegative = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function parseLibrarianContext(value: unknown): LibrarianContext | null {
  if (!isRecord(value) || !isLibrarianId(value.tabId) || value.surface !== 'library') return null;
  const { tabId, location } = value;
  if (location !== undefined && !text(location, 2048)) return null;
  return { tabId, surface: 'library', ...(location !== undefined && { location }) };
}

function validUploads(uploads: unknown): uploads is LibrarianUpload[] {
  return Array.isArray(uploads) && uploads.length <= 3 && uploads.every(file => isRecord(file) &&
    text(file.name, 500) && /\.pdf$/i.test(file.name) && !/[/\\]/.test(file.name) && positive(file.size));
}

export function parseLibrarianStart(value: unknown): LibrarianStart | null {
  if (!isRecord(value) || !isLibrarianId(value.turnId) || value.sessionId !== undefined && !isLibrarianId(value.sessionId) ||
      !text(value.question, 32000)) return null;
  const images = value.images;
  if (images !== undefined && (!Array.isArray(images) || images.length > 3 || images.some(image => !isRecord(image) ||
    !text(image.name, 200) || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType as string) ||
    typeof image.base64 !== 'string' || !image.base64.length || image.base64.length > 4_000_000 || image.base64.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(image.base64)))) return null;
  if (!value.question.trim() && !images?.length) return null;
  const uploads = value.uploads;
  if (uploads !== undefined && !validUploads(uploads)) return null;
  const context = parseLibrarianContext(value.context);
  return context ? { turnId: value.turnId, question: value.question.trim(), context, ...(value.sessionId && { sessionId: value.sessionId }),
    ...(images?.length && { images: (images as LibrarianImage[]).map(({ name, mimeType, base64 }) => ({ name, mimeType, base64 })) }),
    ...(uploads?.length && { uploads: (uploads as LibrarianUpload[]).map(({ name, size }) => ({ name, size })) }) } : null;
}

export function parseLibrarianReceipt(value: unknown): LibrarianReceipt | null {
  if (!isRecord(value) || !isLibrarianId(value.commandId) || !['done', 'failed', 'pending', 'unknown'].includes(value.status as string) ||
      (value.message !== undefined && !text(value.message, 4096)) || (value.declined !== undefined && typeof value.declined !== 'boolean')) return null;
  return { commandId: value.commandId, status: value.status as LibrarianReceiptStatus,
    ...(value.data !== undefined && { data: value.data }), ...(value.message !== undefined && { message: value.message }),
    ...(value.declined === true && { declined: true }) };
}

export function parseLibrarianReceiptRequest(value: unknown): LibrarianReceiptRequest | null {
  if (!isRecord(value)) return null;
  const context = parseLibrarianContext(value.context);
  const receipt = parseLibrarianReceipt(value.receipt);
  return context && receipt ? { context, receipt } : null;
}

export function parseLibrarianSession(value: unknown): LibrarianSession | null {
  if (!isRecord(value) || !isLibrarianId(value.id) || !text(value.title, 32000) || !Array.isArray(value.turns) ||
      !text(value.updatedAt, 100)) return null;
  for (const turn of value.turns) {
    if (!isRecord(turn) || !isLibrarianId(turn.id) || typeof turn.question !== 'string' || typeof turn.answer !== 'string' ||
        !['running', 'complete', 'failed', 'cancelled', 'incomplete'].includes(turn.status as string) ||
        !Array.isArray(turn.steps) || !Array.isArray(turn.artifacts)) return null;
    if (turn.images !== undefined && (!Array.isArray(turn.images) || turn.images.length > 3 ||
        turn.images.some(image => !isRecord(image) || !isLibrarianId(image.id) || !text(image.name, 200)))) return null;
    const usage = turn.contextUsage;
    if (usage !== undefined && (!isRecord(usage) || !nonnegative(usage.used) || !positive(usage.limit) ||
        !nonnegative(usage.compactions) || typeof usage.estimated !== 'boolean' ||
        usage.failed !== undefined && typeof usage.failed !== 'boolean')) return null;
    if (turn.uploads !== undefined && !validUploads(turn.uploads)) return null;
    if (turn.activity !== undefined && (!isRecord(turn.activity) || !['compacting', 'queued', 'generating', 'tool', 'browser', 'waiting_job'].includes(String(turn.activity.phase)) ||
        !nonnegative(turn.activity.startedAt) ||
        turn.activity.elapsedMs !== undefined && !nonnegative(turn.activity.elapsedMs) ||
        turn.activity.prefill !== undefined && (turn.activity.phase !== 'generating' ||
          turn.activity.prefill !== 'waiting' && (!nonnegative(turn.activity.prefill) || turn.activity.prefill > 100)) ||
        turn.activity.label !== undefined && !text(turn.activity.label, 500))) return null;
    if (turn.rounds !== undefined && (!Array.isArray(turn.rounds) || !turn.rounds.every(round => isRecord(round) && positive(round.number) && nonnegative(round.elapsedMs) &&
        nonnegative(round.inputCharacters) && nonnegative(round.toolCalls) && ['queueMs', 'firstTokenMs', 'promptTokens', 'cachedTokens', 'completionTokens', 'sharedPrefixCharacters']
          .every(key => round[key] === undefined || nonnegative(round[key])) && (round.affinity === undefined || typeof round.affinity === 'boolean') &&
          ['backend', 'model', 'toolset'].every(key => round[key] === undefined || text(round[key], 500))))) return null;
    for (const step of turn.steps) {
      if (!isRecord(step) || !text(step.id, 256) || !text(step.action, 256) || !text(step.label, 500) ||
          !['running', 'done', 'failed', 'pending', 'unknown'].includes(step.status as string) ||
          (step.partial !== undefined && typeof step.partial !== 'boolean') ||
          (step.recovered !== undefined && !['retry', 'optional', 'declined', 'duplicate'].includes(step.recovered as string)) ||
          (step.message !== undefined && !text(step.message, 8000))) return null;
    }
    for (const artifact of turn.artifacts) {
      if (!isRecord(artifact) || !isLibrarianId(artifact.id) || !text(artifact.title, 500) ||
          !['quiz', 'diagram', 'image', 'audio'].includes(artifact.kind as string)) return null;
    }
  }
  return value as LibrarianSession;
}

export function parseLibrarianStep(value: unknown): LibrarianStep | null {
  if (!isRecord(value)) return null;
  const session = parseLibrarianSession(value.session);
  if (!session) return null;
  const command = value.command;
  if (command !== undefined && (!isRecord(command) || !isLibrarianId(command.id) || !text(command.action, 256) ||
      !text(command.label, 500) || !isRecord(command.args) || !['read', 'change', 'viewer', 'job'].includes(command.kind as string))) return null;
  return { session, ...(command && { command: command as LibrarianCommand }),
    ...(value.connection === 'owner' || value.connection === 'observer' ? { connection: value.connection } : {}),
    ...(typeof value.cursor === 'string' ? { cursor: value.cursor } : {}) };
}

/** A same-origin reader route for one physical page of a library book. */
export function bookPageLink(book: LibrarianBook, page?: number): string {
  // Markdown ends a link at a closing parenthesis, so parentheses are encoded as well.
  const segment = (value: string) => encodeURIComponent(value).replace(/\(/g, '%28').replace(/\)/g, '%29');
  // Without a page the reader opens at the saved place.
  return `/viewer/${segment(book.folder)}/${segment(book.filename)}${page ? `?page=${page}` : ''}`;
}
