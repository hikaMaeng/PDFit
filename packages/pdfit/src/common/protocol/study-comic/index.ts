import type { BookOutlineEntry } from '../outlines/index.js';
import { parseComicPlot, type ComicPlot } from './plot.js';
import type { ComicAssembledPage, ComicVolumeReview } from './production.js';
import { isComicBalloonPurpose, type ComicBalloonPurpose } from './balloonEdit.js';
export type { ComicAiSet } from './education.js';
export type { StudyBatch, StudyBatchBook, StudyBatchSection, StudyBatchResponse } from './batch.js';
export { parseComicAssembledPages, parseComicLayoutPreview, type ComicAssembledPage } from './production.js';

export const STUDY_COMIC_PATH = '/api/study-comics';
export const STUDY_COMIC_OUTLINE_PATH = `${STUDY_COMIC_PATH}/published`;
export const STUDY_EDUCATION_PATH = '/api/study-education';
export const STUDY_EDUCATION_COMICAI_ROUTE = '/comicai';
export const STUDY_EDUCATION_COMICAI_PATH = STUDY_EDUCATION_PATH + STUDY_EDUCATION_COMICAI_ROUTE;
export const STUDY_EDUCATION_LIBRARY_PATH = STUDY_EDUCATION_PATH + '/library';
export const STUDY_EDUCATION_MODEL_PATH = STUDY_EDUCATION_PATH + '/comicai-model';
export const STUDY_EDUCATION_SETS_PATH = STUDY_EDUCATION_LIBRARY_PATH + '/sets';
export const STUDY_EDUCATION_COMICAI_SETS_PATH = STUDY_EDUCATION_COMICAI_PATH + '/sets';
export const STUDY_EDUCATION_LAYOUTS_PATH = STUDY_EDUCATION_COMICAI_PATH + '/layouts';
export type StudyComicAiSettings = { url: string };
export const STUDY_COMICAI_URL_LIMIT = 2048;

export function parseStudyComicAiUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > STUDY_COMICAI_URL_LIMIT) return null;
  const input = value.trim();
  if (!input) return '';
  if (!/^https?:\/\//i.test(input) || /[\s\\?#]/.test(input) || !URL.canParse(input)) return null;
  const url = new URL(input);
  if (url.username || url.password) return null;
  return url.href.replace(/\/+$/, '');
}

export const STUDY_EDUCATION_PHOTO_BYTES = 5 * 1024 * 1024;
export const STUDY_COMIC_IMAGE_BYTES = 8 * 1024 * 1024;
export const STUDY_EDUCATION_BACKGROUND_LIMIT = 6000;
export const STUDY_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type EducationCharacterInput = { name: string; persona: string; appearance: string; importance: number };
export type EducationCharacter = EducationCharacterInput & { id: string; photos: string[] };
export type EducationSettings = { background: string; characters: EducationCharacter[] };
export type ComicCharacter = { id: string; profileId?: string; name: string; persona: string; appearance: string };
export const MIN_COMIC_PANELS = 3;
export const MAX_COMIC_PANELS = 6;

export type ComicSection = { key: string; title: string; first: number; last: number; nextTitle?: string; sharedEnd?: true };
export type ComicBook = { folder: string; filename: string; key: string };
export type ComicOutlineStatus = {
  published: string[];
  existing: string[];
  comicAiConfigured: boolean;
  hasPreparedEpisodes: boolean;
};
export type ComicBalloon = { x: number; y: number; width: number; height: number };
export type ComicLettering = { revision: string; balloons: ComicBalloon[] | null };
export type ComicRejectedArt = { attempt: string; observation: string };
export type ComicEditorPage = { hasImage: boolean; balloons: ComicBalloon[] | null; candidate?: ComicRejectedArt };
export type ComicEditorSnapshot = { revision: string | null; draft: ComicStoryboard; pages: ComicEditorPage[] };
export type ComicPanel = {
  plot?: ComicPlot;
  frame?: 'wide' | 'beat';
  pose?: { actor: string; id: string };
  composedLettering?: boolean;
  scene: string;
  lesson: string;
  page: number;
  cast: string[];
  dialogue: Array<{ speaker: string; text: string; purpose?: ComicBalloonPurpose }>;
  figureLabels?: string[];
  balloons?: ComicBalloon[];
};
export type ComicTailSide = 'left' | 'right';
export type ComicTailEdit = {
  panel: number;
  lines: Array<{ line: number; speaker: string; side: ComicTailSide }>;
};
export type ComicLineEdit = { line: number; text: string };
export type ComicPanelEdit = {
  scene?: string;
  lesson?: string;
  dialogue?: ComicLineEdit[];
  scenario?: { scene: number; action?: string; dialogue?: ComicLineEdit[] };
  visuals?: Array<{ item: number; brief: string }>;
  directions?: Array<{ panel: number; text: string }>;
};
export type ComicScript = { title: string; panels: ComicPanel[] };
export type ComicProductionDetails = { setName?: string; episodeTitle?: string; volumeReview?: ComicVolumeReview };
export type ComicStoryboard = ComicScript & { characters: ComicCharacter[]; background: string; assembledPages?: ComicAssembledPage[]; production?: ComicProductionDetails };
export type ComicError = 'outline' | 'ocr' | 'length' | 'config' | 'comicai' | 'comicaiConnection' | 'educationSet' | 'educationLlm' | 'educationImage' | 'busy' | 'sourceCooldown' | 'changed' | 'script' | 'image' | 'balloons' | 'balloonVision' | 'upload' | 'failed';
export type ComicRecord = {
  revision: string;
  imageRevision?: string | null;
  draft: ComicStoryboard;
  published: ComicStoryboard | null;
};
export type ComicProgress = { stage: 'script' } | { stage: 'images'; done: number; total: number };
export type ComicJob = {
  kind?: 'episode' | 'production';
  production?: ComicProductionDetails;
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
export const COMIC_LLM_STAGES = ['summary', 'objectives', 'scenario', 'visuals', 'storyboard'] as const;
export type ComicLlmStage = typeof COMIC_LLM_STAGES[number];
export const COMIC_PRODUCTION_STAGES = ['objectives', 'episode_match', 'scenario', 'visuals', 'layout', 'storyboard', 'art', 'review', 'assemble'] as const;
export type ComicProductionStage = typeof COMIC_PRODUCTION_STAGES[number];
export type ComicTaskStage = ComicLlmStage | 'image' | 'lettering' | Exclude<ComicProductionStage, 'art'>;
export type ComicTask = {
  id: string;
  kind?: ComicJob['kind'];
  production?: ComicProductionDetails;
  jobId: string;
  bookTitle: string;
  section: ComicSection;
  stage: ComicTaskStage;
  page: number;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'pending';
  error: ComicError | null;
  canRetry: boolean;
  artObservation?: string | null;
  reviewPanel?: number;
};
export type ComicPipeline = {
  kind?: 'episode' | 'production';
  id: string;
  tasks: ComicTask[];
  artifacts: Partial<Record<ComicTaskStage, unknown>>;
  balloonDraft?: unknown;
};
export type ComicStatus = {
  section: ComicSection;
  record: ComicRecord | null;
  progress: ComicProgress | null;
  error: ComicError | null;
  stale: boolean | null; // null when the saved copy could not be checked against the source
  job?: ComicJob;
};
export type ComicSaved = Pick<ComicStatus, 'record' | 'progress' | 'error' | 'job'>;
export type ComicSummaryOrigin = 'reader' | 'metadata';
export type ComicAction = { mode: 'initial' | 'rewrite' | 'render' | 'save' | 'resume'; revision: string | null; storyboard?: ComicScript; setId?: string; bookSummary?: string; summaryOrigin?: ComicSummaryOrigin };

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

export function parseComicTailEdit(value: unknown, story: ComicStoryboard): ComicTailEdit | null {
  const raw = record(value);
  if (!raw || Object.keys(raw).some(key => key !== 'panel' && key !== 'lines') ||
      typeof raw.panel !== 'number' || !Number.isSafeInteger(raw.panel) || raw.panel < 1 ||
      !Array.isArray(raw.lines) || !raw.lines.length) return null;
  const dialogue = story.panels[raw.panel - 1]?.dialogue;
  if (!dialogue || raw.lines.length > dialogue.length) return null;
  const lines: ComicTailEdit['lines'] = [];
  for (const entry of raw.lines) {
    const tail = record(entry);
    if (!tail || Object.keys(tail).some(key => key !== 'line' && key !== 'speaker' && key !== 'side') ||
        typeof tail.line !== 'number' || !Number.isSafeInteger(tail.line) || tail.line < 1 ||
        typeof tail.speaker !== 'string' || tail.speaker === 'narrator' || dialogue[tail.line - 1]?.speaker !== tail.speaker ||
        (tail.side !== 'left' && tail.side !== 'right') || lines.some(line => line.line === tail.line)) return null;
    lines.push({ line: tail.line, speaker: tail.speaker, side: tail.side });
  }
  return { panel: raw.panel, lines };
}

export function parseComicPanelEdit(value: unknown): ComicPanelEdit | null {
  const keys = (raw: Record<string, unknown>, allowed: string[]) => Object.keys(raw).every(key => allowed.includes(key));
  const number = (raw: unknown): raw is number => typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0;
  const field = (raw: unknown, limit: number) => raw === undefined || word(raw, limit);
  function edits<I extends string, T extends string>(raw: unknown, index: I, text: T, limit: number) {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const seen = new Set<number>();
    const entries: Array<Record<I, number> & Record<T, string>> = [];
    for (const entry of raw) {
      const item = record(entry);
      const id = item?.[index], content = item?.[text];
      if (!item || !keys(item, [index, text]) || !number(id) || seen.has(id) || !word(content, limit)) return null;
      seen.add(id);
      entries.push({ [index]: id, [text]: content.trim() } as Record<I, number> & Record<T, string>);
    }
    return entries;
  }
  const raw = record(value);
  if (!raw || !keys(raw, ['scene', 'lesson', 'dialogue', 'scenario', 'visuals', 'directions']) ||
      !field(raw.scene, 800) || !field(raw.lesson, 300)) return null;
  const dialogue = edits(raw.dialogue, 'line', 'text', 300);
  const visuals = edits(raw.visuals, 'item', 'brief', 1600);
  const directions = edits(raw.directions, 'panel', 'text', 600);
  if (dialogue === null || visuals === null || directions === null) return null;
  let scenario: ComicPanelEdit['scenario'];
  if (raw.scenario !== undefined) {
    const nested = record(raw.scenario);
    if (!nested || !keys(nested, ['scene', 'action', 'dialogue']) ||
        !number(nested.scene) || !field(nested.action, 1600)) return null;
    const lines = edits(nested.dialogue, 'line', 'text', 300);
    if (lines === null || (!nested.action && !lines)) return null;
    scenario = { scene: nested.scene, ...(typeof nested.action === 'string' && { action: nested.action.trim() }),
      ...(lines && { dialogue: lines }) };
  }
  if (!raw.scene && !raw.lesson && !dialogue && !visuals && !directions && !scenario) return null;
  return {
    ...(typeof raw.scene === 'string' && { scene: raw.scene.trim() }),
    ...(typeof raw.lesson === 'string' && { lesson: raw.lesson.trim() }),
    ...(dialogue && { dialogue }), ...(scenario && { scenario }), ...(visuals && { visuals }), ...(directions && { directions }),
  };
}

export function parseEducationCharacter(value: unknown): EducationCharacterInput | null {
  const raw = record(value);
  if (!raw || !word(raw.name, 120) || !word(raw.persona, 2400) || typeof raw.appearance !== 'string' ||
      raw.appearance.length > 1200 || raw.appearance.includes('\0') || typeof raw.importance !== 'number' ||
      !Number.isSafeInteger(raw.importance)) return null;
  return { name: raw.name.trim(), persona: raw.persona.trim(), appearance: raw.appearance.trim(), importance: raw.importance };
}

export function parseComicBalloonRects(value: unknown, expected: number): ComicBalloon[] | null {
  if (!Array.isArray(value) || value.length !== expected) return null;
  const regions: ComicBalloon[] = [];
  for (const entry of value) {
    const raw = record(entry);
    if (!raw) return null;
    const { x, y, width, height } = raw;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' ||
        ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
        x + width > 1 + 1e-6 || y + height > 1 + 1e-6 ||
        regions.some((r) => Math.min(x + width, r.x + r.width) - Math.max(x, r.x) > 1e-6 &&
          Math.min(y + height, r.y + r.height) - Math.max(y, r.y) > 1e-6)) return null;
    regions.push({ x, y, width, height });
  }
  return regions;
}

export function parseComicStoryboard(value: unknown, section: ComicSection, characters: readonly ComicCharacter[],
  mode: boolean | 'production' = false): ComicScript | null {
  const manual = mode === true;
  const production = mode === 'production';
  const validIds = new Set(characters.map(({ id }) => id));
  const raw = record(value);
  if (!raw || !word(raw.title, 200) || !Array.isArray(raw.panels) ||
      (production ? raw.panels.length < 1 : raw.panels.length > MAX_COMIC_PANELS ||
        (!manual && raw.panels.length < MIN_COMIC_PANELS))) return null;
  const panels: ComicPanel[] = [];
  for (const item of raw.panels) {
    const panel = record(item);
    if (!panel || !(word(panel.scene, 800) || (manual && panel.scene === '')) ||
        !(word(panel.lesson, 300) || (manual && panel.lesson === '')) ||
        typeof panel.page !== 'number' || !Number.isInteger(panel.page) || panel.page < section.first || panel.page > section.last ||
        !Array.isArray(panel.cast) || panel.cast.length > 5 || new Set(panel.cast).size !== panel.cast.length ||
        !panel.cast.every((id) => typeof id === 'string' && validIds.has(id)) ||
        (panel.frame !== undefined && panel.frame !== 'wide' && panel.frame !== 'beat') ||
        !Array.isArray(panel.dialogue) || panel.dialogue.length > 4) return null;
    const dialogue: ComicPanel['dialogue'] = [];
    for (const line of panel.dialogue) {
      const bubble = record(line);
      if (!bubble || !word(bubble.text, 300) ||
          (typeof bubble.speaker !== 'string' || (bubble.speaker !== 'narrator' && !panel.cast.includes(bubble.speaker)))) return null;
      dialogue.push({ speaker: bubble.speaker, text: bubble.text.trim(),
        ...(isComicBalloonPurpose(bubble.purpose) ? { purpose: bubble.purpose } : {}) });
    }
    const plot = panel.plot === undefined ? undefined : parseComicPlot(panel.plot);
    if (plot === null) return null;
    const labels = panel.figureLabels;
    const pose = record(panel.pose);
    if (labels !== undefined && (!Array.isArray(labels) || labels.length > 12 ||
        !labels.every((label) => typeof label === 'string' && label.length <= 180 && !label.includes('\0')))) return null;
    panels.push({ scene: panel.scene.trim(), lesson: panel.lesson.trim(), page: panel.page, cast: panel.cast, dialogue,
      ...(panel.frame ? { frame: panel.frame } : {}), ...(plot ? { plot } : {}),
      ...(pose && typeof pose.actor === 'string' && panel.cast.includes(pose.actor) &&
        typeof pose.id === 'string' && /^[\w-]{1,80}$/.test(pose.id) ? { pose: { actor: pose.actor, id: pose.id } } : {}),
      ...(Array.isArray(labels) ? { figureLabels: labels.map((label: string) => label.trim()).filter(Boolean) } : {}) });
  }
  return { title: raw.title.trim(), panels };
}

const quotedFigureText = /"([^"\r\n]+)"|“([^”\r\n]+)”|‘([^’\r\n]+)’|(?<![\p{L}\p{N}])'([^'\r\n]+)'/gu;
const figureTextContext = /\b(?:axes|axis|box|label(?:s|ed|led)?|caption|diagram|chart|graph|annotation|reads|reading)\b/i;

export function comicFigureLabels(panel: ComicPanel): string[] {
  if (panel.figureLabels) return panel.figureLabels;
  const labels = new Set<string>();
  for (const sentence of comicSceneSentences(panel.scene)) {
    if (!figureTextContext.test(sentence)) continue;
    for (const match of sentence.matchAll(quotedFigureText)) {
      const label = match.slice(1).find(Boolean)?.trim();
      if (label) labels.add(label);
    }
  }
  return [...labels];
}

function comicSceneSentences(scene: string): string[] {
  return scene.split(/(?<=[.!?])\s+(?=[A-Z])|\r?\n/);
}

export function comicSceneWithoutLiteralText(scene: string): string {
  return comicSceneSentences(scene)
    .filter((sentence) => !/^(?:(?:a|the|bottom|top|an)\s+)*(?:dialogue|speech|caption|annotation|lettering|text)\b/i.test(sentence.trim()))
    .map((sentence) => sentence.replace(quotedFigureText, '')
      .replace(/\b(?:labeled|labelled|marked|captioned)(?:\s+(?:above|below|with))?\s*(?=[.,;:]|$)/gi, '')
      .replace(/\s+([.,;:])/g, '$1'))
    .join(' ').trim();
}
