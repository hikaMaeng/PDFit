export type AiModelProgress = 'queued' | 'running';

export const AI_MODEL_PROGRESS_MEDIA_TYPE = 'application/vnd.pdfit.ai-progress+event-stream';
export const AI_MODEL_EVENT_STREAM = 'text/event-stream';
export const AI_MODEL_DEFAULT_TIMEOUT_MINUTES = 20;
export const AI_MODEL_MAX_TIMEOUT_MINUTES = Math.floor(2_147_483_647 / 60_000);
export const DEFAULT_TTS_MODEL = 'qwen3-tts-1.7b-base';
export const DEFAULT_TTS_VOICE = 'alloy';
export const TTS_SETTINGS_TEXT_LIMIT = 300;
export const MEDIA_MODEL_TEXT_LIMIT = 300;
export const APIBOND_MEDIA_PRESET = {
  url: 'http://host.docker.internal:18180/v1', image: 'unsloth-noobai-xl', video: 'unsloth-ltx-2.5',
} as const;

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
