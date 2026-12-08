import type { BookOutlineEntry } from '../outlines/index.js';
import type { ComicBalloon, ComicScript, ComicSection, ComicStoryboard, ComicError, ComicLlmStage, EducationCharacterInput } from '@comicai/core/story';
export type { ComicBalloon, ComicCharacter, ComicError, ComicLlmStage, ComicPanel, ComicScript, ComicSection, ComicStoryboard, EducationCharacter, EducationCharacterInput, EducationSettings } from '@comicai/core/story';
export { MIN_COMIC_PANELS, MAX_COMIC_PANELS, COMIC_LLM_STAGES, parseComicStoryboard, parseComicBalloonRects, comicFigureLabels, comicSceneWithoutLiteralText } from '@comicai/core/story';

export const STUDY_COMIC_PATH = '/api/study-comics';
export const STUDY_COMIC_OUTLINE_PATH = `${STUDY_COMIC_PATH}/published`;
export const STUDY_EDUCATION_PATH = '/api/study-education';
export const STUDY_EDUCATION_PHOTO_BYTES = 5 * 1024 * 1024;
export const STUDY_COMIC_IMAGE_BYTES = 8 * 1024 * 1024;
export const STUDY_EDUCATION_BACKGROUND_LIMIT = 6000;
export const STUDY_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type ComicBook = { folder: string; filename: string; key: string };
export type ComicOutlineStatus = { published: string[] };
export type ComicLettering = { revision: string; balloons: ComicBalloon[] | null };
export type ComicRejectedArt = { attempt: string; observation: string };
export type ComicEditorPage = { hasImage: boolean; balloons: ComicBalloon[] | null; candidate?: ComicRejectedArt };
export type ComicEditorSnapshot = { revision: string | null; draft: ComicStoryboard; pages: ComicEditorPage[] };
export type ComicRecord = {
  revision: string;
  imageRevision?: string | null;
  draft: ComicStoryboard;
  published: ComicStoryboard | null;
};
export type ComicProgress = { stage: 'script' } | { stage: 'images'; done: number; total: number };
export type ComicJob = {
  id: string;
  bookTitle: string;
  section: ComicSection;
  phase: 'script' | 'images' | 'done' | 'failed' | 'cancelled' | 'draft';
  running: boolean;
  scriptSkipped: boolean;
  done: number;
  total: number;
  error: ComicError | null;
  resumable?: boolean;
  hasCheckpoints?: boolean;
};
export type ComicTaskStage = ComicLlmStage | 'image' | 'lettering';
export type ComicTask = {
  id: string;
  jobId: string;
  bookTitle: string;
  section: ComicSection;
  stage: ComicTaskStage;
  page: number;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'pending';
  error: ComicError | null;
  canRetry: boolean;
  artObservation?: string | null;
};
export type ComicPipeline = {
  id: string;
  tasks: ComicTask[];
  artifacts: Partial<Record<ComicLlmStage, unknown>>;
};
export type ComicStatus = {
  section: ComicSection;
  record: ComicRecord | null;
  progress: ComicProgress | null;
  error: ComicError | null;
  stale: boolean;
  job?: ComicJob;
};
export type ComicSaved = Pick<ComicStatus, 'record' | 'progress' | 'error' | 'job'>;
export type ComicAction = { mode: 'initial' | 'rewrite' | 'render' | 'save' | 'resume'; revision: string | null; storyboard?: ComicScript };

export function comicSection(entries: readonly BookOutlineEntry[], index: number, pageCount: number): ComicSection | null {
  const entry = entries[index];
  if (!entry || !entry.title.trim() || entry.page === null || entry.page < 1 || entry.page > pageCount) return null;
  let boundary = index + 1;
  let lastChildPage = entry.page;
  while (boundary < entries.length && entries[boundary]!.depth > entry.depth) {
    const childPage = entries[boundary++]!.page;
    if (childPage !== null) {
      if (childPage < lastChildPage || childPage > pageCount) return null;
      lastChildPage = childPage;
    }
  }
  const next = entries[boundary];
  if (next && (next.page === null || next.page < lastChildPage || next.page > pageCount)) return null;
  const last = next ? Math.max(lastChildPage, next.page! - 1) : pageCount;
  return { key: entry.key, title: entry.title, first: entry.page, last,
    ...(next ? { nextTitle: next.title } : {}), ...(next?.page === last ? { sharedEnd: true as const } : {}) };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function word(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !value.includes('\0');
}

export function parseEducationCharacter(value: unknown): EducationCharacterInput | null {
  const raw = record(value);
  if (!raw || !word(raw.name, 120) || !word(raw.persona, 2400) || typeof raw.appearance !== 'string' ||
      raw.appearance.length > 1200 || raw.appearance.includes('\0') || typeof raw.importance !== 'number' ||
      !Number.isSafeInteger(raw.importance)) return null;
  return { name: raw.name.trim(), persona: raw.persona.trim(), appearance: raw.appearance.trim(), importance: raw.importance };
}
