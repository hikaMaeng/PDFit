export type AiModelProgress = 'queued' | 'running';

export const AI_MODEL_PROGRESS_MEDIA_TYPE = 'application/vnd.pdfit.ai-progress+event-stream';
export const AI_MODEL_EVENT_STREAM = 'text/event-stream';
export const AI_MODEL_DEFAULT_TIMEOUT_MINUTES = 20;
export const AI_MODEL_MAX_TIMEOUT_MINUTES = Math.floor(2_147_483_647 / 60_000);
export const DEFAULT_AI_MODEL_CONCURRENCY = 1;
export const MAX_AI_MODEL_CONCURRENCY = 2_147_483_647;
export const DEFAULT_TTS_VOICE = 'alloy';
export const MEDIA_MODEL_TEXT_LIMIT = 300;
export const MEDIA_MODEL_ROLES = ['ocr', 'image', 'imageEdit', 'video', 'tts'] as const;
export const DEFAULT_MEDIA_MODEL_ROLES = ['ocr', 'tts', 'image'] as const;
export const DEFAULT_AI_MODEL_ROLES = ['llm', 'embedding', ...DEFAULT_MEDIA_MODEL_ROLES] as const;
export const MEDIA_MODEL_LIMIT = 64;

export type AiMediaModelRole = typeof MEDIA_MODEL_ROLES[number];
export type DefaultMediaModelRole = typeof DEFAULT_MEDIA_MODEL_ROLES[number];
export type DefaultAiModelRole = typeof DEFAULT_AI_MODEL_ROLES[number];
export type DefaultAiModelConcurrency = Record<DefaultAiModelRole, number>;

export function isAiModelConcurrency(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_AI_MODEL_CONCURRENCY;
}
export type AiMediaModel = { id?: string } & (
  | { role: Exclude<AiMediaModelRole, 'tts'>; name: string; voice?: never }
  | { role: 'tts'; name: string; voice?: string });

export function isAiMediaModel(value: unknown): value is AiMediaModel {
  if (!value || typeof value !== 'object') return false;
  const model = value as Partial<AiMediaModel>;
  const isText = (text: unknown): text is string =>
    typeof text === 'string' && text.length <= MEDIA_MODEL_TEXT_LIMIT && !text.includes('\0');
  return MEDIA_MODEL_ROLES.some((role) => role === model.role) && isText(model.name) && !!model.name.trim()
    && (model.id === undefined || (isText(model.id) && !!model.id.trim() && model.id.length <= 100))
    && (model.voice === undefined || (model.role === 'tts' && isText(model.voice)));
}

export function legacyMediaModels(models: AiServerModels): AiMediaModel[] {
  return MEDIA_MODEL_ROLES.flatMap((role): AiMediaModel[] => {
    const name = models[legacyMediaModelField(role)]?.trim();
    if (!name) return [];
    return [role === 'tts' ? { role, name, voice: models.ttsVoice?.trim() } : { role, name }];
  });
}

export function legacyMediaModelField(role: AiMediaModelRole) {
  return role === 'ocr' ? 'vision' : role;
}

export interface AiServerModels {
  vision?: string;
  llm?: string;
  embedding?: string;
  tts?: string;
  ttsVoice?: string;
  image?: string;
  imageEdit?: string;
  video?: string;
  mediaApi?: 'apibond' | '';
}

export function isAiModelTimeoutMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= AI_MODEL_MAX_TIMEOUT_MINUTES;
}

export function aiModelTimeoutMs(minutes = AI_MODEL_DEFAULT_TIMEOUT_MINUTES): number {
  return minutes * 60_000;
}

export type AiModelEvent =
  | { type: 'progress'; phase: AiModelProgress; item?: number }
  | { type: 'result'; status: number; body: unknown };

export function parseAiModelEvent(value: unknown): AiModelEvent | null {
  if (!value || typeof value !== 'object' || !('type' in value)) return null;
  if (value.type === 'progress' && 'phase' in value && (value.phase === 'queued' || value.phase === 'running')) {
    if (!('item' in value)) return { type: 'progress', phase: value.phase };
    if (typeof value.item === 'number' && Number.isSafeInteger(value.item) && value.item >= 0) {
      return { type: 'progress', phase: value.phase, item: value.item };
    }
  }
  if (value.type === 'result' && 'body' in value && 'status' in value && typeof value.status === 'number' &&
      Number.isInteger(value.status) && value.status >= 200 && value.status <= 599 && ![204, 205, 304].includes(value.status)) {
    return { type: 'result', status: value.status, body: value.body };
  }
  return null;
}
