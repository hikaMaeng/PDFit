export type ComicAiSet = { id: string; name: string; episodeCount: number };
export type SetCharacter = { id: string; name: string; persona: string; appearance: string; importance?: number; photos?: string[] };
export type SetReference = { profileId: string; image: string };
export type EducationSet = {
  name: string;
  settings: { background: string; characters: SetCharacter[] };
  references: SetReference[];
};
export type DramaOutline = { id: string; family: string; setup: string; turn: string; payoff: string };
export type EpisodeDraft = {
  title: string;
  characterIds: string[];
  outline?: DramaOutline;
  premise: string;
  conflict: string;
  turningPoint: string;
  resolution: string;
  adaptationHooks: string[];
};
export type PreparedEpisode = EpisodeDraft & { id: string };
export type EducationSetSnapshot = { set: EducationSet; episodes: PreparedEpisode[]; revision?: string };
export type ComicAiTextSelection = { serverId: number; modelId: string; connectionVersion: string; model: string };
export type ResolveComicAiText = () => Promise<ComicAiTextSelection | null>;
export const EPISODE_TEXT_FIELDS = ['premise', 'conflict', 'turningPoint', 'resolution'] as const;
export const COMICAI_REFERENCE_LIMIT = 20;
export const EDUCATION_SET_NAME_LIMIT = 120;
export const EDUCATION_LANGUAGES = ['en', 'ko', 'zh', 'es', 'hi', 'ar', 'fr', 'pt', 'ru', 'ms', 'bn', 'ja'] as const;

export type EpisodeDraftPhase = 'preparing' | 'assigning' | 'generating' | 'validating';
export type EpisodeGenerationIssue = 'provider' | 'invalidDraft' | 'invalidInput' | 'comicAiStorage' |
  'missingJob' | 'invalidResults' | 'saveFailed';
export type EpisodeGenerationProgress = {
  phase: EpisodeDraftPhase | 'saving';
  completed?: number;
  active?: { index: number; status: 'generating' | 'validating' }[];
};
export type EpisodeGeneration = {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  requested: number;
  count?: number;
  progress?: EpisodeGenerationProgress | null;
  issue?: { code: EpisodeGenerationIssue; index?: number } | null;
};

export function validSetDraft({ name, settings }: EducationSet): boolean {
  return Boolean(name.trim() && settings.background.trim() && settings.characters.length >= 2
    && settings.characters.every(({ name, persona, appearance }) => name.trim() && persona.trim() && appearance.trim()));
}

export function parseEducationSetName(value: unknown): string | null {
  if (typeof value !== 'string' || value.includes('\0')) return null;
  const name = value.trim();
  return name && Array.from(name).length <= EDUCATION_SET_NAME_LIMIT ? name : null;
}

export function emptyEducationSet(name: string): EducationSet {
  return { name, settings: { background: '', characters: [] }, references: [] };
}

export function validEpisodeDraft(draft: EpisodeDraft): boolean {
  return Boolean(draft.title.trim() && draft.characterIds.length >= 2
    && EPISODE_TEXT_FIELDS.every(field => draft[field].trim())
    && draft.adaptationHooks.length >= 1 && draft.adaptationHooks.length <= 8
    && draft.adaptationHooks.every(hook => Array.from(hook).length <= 500));
}
