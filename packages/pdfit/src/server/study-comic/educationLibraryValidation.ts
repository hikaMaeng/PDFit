import { EPISODE_TEXT_FIELDS, parseEducationSetName, type EducationSet, type EpisodeDraft } from '../../common/protocol/study-comic/education.js';

const text = (value: unknown, max: number) => typeof value === 'string' && !value.includes('\0') && Array.from(value.trim()).length <= max ? value.trim() : '';
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
export const titleKey = (title: string) => title.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export function parseEducationSet(value: unknown): EducationSet | null {
  const input = object(value);
  const settings = object(input?.settings);
  const name = parseEducationSetName(input?.name);
  const background = text(settings?.background, 8000);
  if (!name || !background || !Array.isArray(settings?.characters) || settings.characters.length < 2 ||
      !Array.isArray(input?.references)) return null;
  const ids = new Set<string>();
  const characters: EducationSet['settings']['characters'] = [];
  for (const item of settings.characters) {
    const person = object(item);
    const id = text(person?.id, 80);
    const name = text(person?.name, 120);
    const persona = text(person?.persona, 1600);
    const appearance = text(person?.appearance, 1600);
    if (!id || !name || !persona || !appearance || ids.has(id)) return null;
    ids.add(id);
    characters.push({ id, name, persona, appearance, ...(Number.isSafeInteger(person?.importance) && { importance: Number(person?.importance) }) });
  }
  const promptLength = characters.reduce((sum, { id, name, persona, appearance }, index) =>
    sum + Array.from(JSON.stringify({ id: 'c' + (index + 1), profileId: id, name, persona, appearance })).length, Array.from(background).length);
  if (promptLength > 16_000) return null;
  const references: EducationSet['references'] = [];
  for (const candidate of input.references) {
    const reference = object(candidate);
    const profileId = reference?.profileId;
    const image = reference?.image;
    if (typeof profileId !== 'string' || !ids.has(profileId) || typeof image !== 'string' || image.length > 5_592_408 ||
        image.length % 4 !== 0 || !/^(?:iVBOR|\/9j\/|UklGR)[A-Za-z0-9+/]+={0,2}$/.test(image)) return null;
    references.push({ profileId, image });
  }
  return { name, settings: { background, characters }, references };
}

export function parseEpisode(value: unknown): EpisodeDraft | null {
  const candidate = object(value);
  const title = text(candidate?.title, 120);
  const characterIds = candidate?.characterIds;
  const hooks = candidate?.adaptationHooks;
  if (!title || !titleKey(title) || !Array.isArray(characterIds) || characterIds.length < 2 ||
      new Set(characterIds).size !== characterIds.length || characterIds.some(id => !text(id, 80)) ||
      !Array.isArray(hooks) || hooks.length < 1 || hooks.length > 8) return null;
  const adaptationHooks = hooks.map(hook => text(hook, 500));
  const draft: EpisodeDraft = { title, characterIds, adaptationHooks, premise: '', conflict: '', turningPoint: '', resolution: '' };
  if (candidate?.outline !== undefined) {
    const outline = object(candidate.outline);
    const id = text(outline?.id, 80);
    const family = text(outline?.family, 80);
    const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
    const setup = text(outline?.setup, 500);
    const turn = text(outline?.turn, 500);
    const payoff = text(outline?.payoff, 500);
    if (!slug.test(id) || !slug.test(family) || !setup || !turn || !payoff) return null;
    draft.outline = { id, family, setup, turn, payoff };
  }
  for (const key of EPISODE_TEXT_FIELDS) draft[key] = text(candidate?.[key], 2000);
  return adaptationHooks.every(Boolean) && EPISODE_TEXT_FIELDS.every(key => draft[key]) ? draft : null;
}

export function episodeFitsSet(episode: EpisodeDraft, set: EducationSet) {
  const ids = new Set(set.settings.characters.map(person => person.id));
  return episode.characterIds.every(id => ids.has(id));
}
