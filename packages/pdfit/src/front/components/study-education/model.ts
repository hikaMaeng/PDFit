import { parseStudyComicAiUrl, STUDY_EDUCATION_COMICAI_PATH, STUDY_EDUCATION_LIBRARY_PATH } from '../../../common/protocol/study-comic/index.js';
import {
  EDUCATION_REFERENCE_LIMIT, validEpisodeDraft, validSetDraft,
  type ComicAiSet, type EducationSet, type EducationSetSnapshot, type EpisodeDraft, type EpisodeGeneration, type PreparedEpisode, type SetCharacter,
} from '../../../common/protocol/study-comic/education.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

type EducationError = 'request' | 'photo' | 'invalid' | 'missing' | 'busy' | 'comicai' | 'comicaiConnection';
type EpisodeForm = { id?: string; draft: EpisodeDraft; hooks: string };
type LibrarySet = EducationSetSnapshot & { generation?: EpisodeGeneration | null };
const errors = new Set<string>(['invalid', 'missing', 'busy', 'comicai', 'comicaiConnection']);
const settingsPath = STUDY_EDUCATION_COMICAI_PATH;
const libraryPath = STUDY_EDUCATION_LIBRARY_PATH;
const json = (method: string, body: object) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const isRunning = (generation?: EpisodeGeneration) => generation?.status === 'queued' || generation?.status === 'running';
const emptySet = (): EducationSet => ({ name: '', settings: { background: '', characters: [] }, references: [] });
const emptyEpisode = (): EpisodeDraft => ({ title: '', characterIds: [], premise: '', conflict: '', turningPoint: '', resolution: '', adaptationHooks: [] });

async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (!response.ok) {
    const data: { code?: string } = await response.json().catch(() => ({}));
    throw new Error(data.code);
  }
  return response.status === 204 ? undefined as T : response.json();
}

export class StudyEducationModel extends Emitter {
  loaded = false;
  busy = false;
  error: EducationError | null = null;
  comicAiUrl = '';
  savedComicAiUrl = '';
  sets: ComicAiSet[] = [];
  selected = '';
  draft: EducationSet | null = null;
  character = '';
  episodes: PreparedEpisode[] = [];
  episode: EpisodeForm | null = null;
  removing: 'set' | 'episode' | null = null;
  generationCount = '3';
  generation: EpisodeGeneration | undefined;
  #stored: EducationSet | null = null;
  #revision?: string;
  #dirty = false;
  #generationKey: { input: string; key: string } | null = null;
  #polling = false;

  get comicAiUrlValid() { return parseStudyComicAiUrl(this.comicAiUrl) !== null; }
  get comicAiUrlChanged() { return parseStudyComicAiUrl(this.comicAiUrl) !== this.savedComicAiUrl; }
  get activeCharacter() { return this.draft?.settings.characters.find(person => person.id === this.character); }
  get canSaveSet() { return this.draft && this.#dirty && validSetDraft(this.draft); }
  get savedCharacters() { return this.#stored?.settings.characters ?? []; }
  get canSaveEpisode() { return this.episode && validEpisodeDraft(this.episode.draft); }
  get generating() { return isRunning(this.generation); }
  get countIsValid() {
    const count = Number(this.generationCount);
    return Number.isSafeInteger(count) && count >= 1 && count <= 0xffff_ffff;
  }

  async #run(work: () => Promise<void>, errorOverride?: EducationError) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.emit();
    try { await work(); }
    catch (error) {
      const code = error instanceof Error ? error.message : '';
      this.error = errorOverride ?? (errors.has(code) ? code as EducationError : 'request');
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  load = () => this.#run(async () => {
    if (!this.loaded) {
      const { url } = await read<{ url: string }>(settingsPath);
      this.comicAiUrl = this.savedComicAiUrl = url;
      this.loaded = true;
    }
    await this.#list();
  });

  setComicAiUrl(url: string) { this.comicAiUrl = url; this.emit(); }
  saveComicAiUrl = () => this.#run(async () => {
    const url = parseStudyComicAiUrl(this.comicAiUrl);
    if (url === null || url === this.savedComicAiUrl) return;
    const saved = await read<{ url: string }>(settingsPath, json('PUT', { url }));
    this.comicAiUrl = this.savedComicAiUrl = saved.url;
  });

  async #list() { this.sets = (await read<{ sets: ComicAiSet[] }>(libraryPath + '/sets')).sets; }

  #show(id: string, snapshot: LibrarySet | null) {
    this.selected = id;
    this.draft = snapshot?.set ?? null;
    this.#stored = id && this.draft ? structuredClone(this.draft) : null;
    this.#revision = snapshot?.revision;
    this.#dirty = !id && this.draft !== null;
    this.episodes = snapshot?.episodes ?? [];
    this.character = this.draft?.settings.characters[0]?.id ?? '';
    this.episode = this.removing = null;
    this.generation = snapshot?.generation ?? undefined;
  }

  #setPath() { return libraryPath + '/sets/' + this.selected; }
  select = (id: string) => this.#run(async () => {
    const snapshot = await read<LibrarySet>(libraryPath + '/sets/' + id);
    this.#show(id, snapshot);
  });
  newSet = () => { this.error = null; this.#show('', { set: emptySet(), episodes: [] }); this.emit(); };
  importLegacy = () => this.#run(async () => {
    const draft = await read<EducationSet>(libraryPath + '/legacy');
    this.#show('', { set: draft, episodes: [] });
  });
  editSet(field: 'name' | 'background', text: string) {
    if (!this.draft) return;
    if (field === 'name') this.draft.name = text;
    else this.draft.settings.background = text;
    this.#touch();
  }
  #touch() { this.#dirty = true; this.emit(); }
  saveSet = () => this.#run(async () => {
    if (!this.draft || !this.canSaveSet) return;
    const input = structuredClone(this.draft);
    input.name = input.name.trim();
    input.settings.background = input.settings.background.trim();
    for (const character of input.settings.characters) {
      character.name = character.name.trim();
      character.persona = character.persona.trim();
      character.appearance = character.appearance.trim();
    }
    const result = await read<{ id: string }>(this.selected ? this.#setPath() : libraryPath + '/sets',
      json(this.selected ? 'PUT' : 'POST', { ...input, revision: this.#revision }));
    this.#show(result.id, await read<LibrarySet>(libraryPath + '/sets/' + result.id));
    await this.#list();
  });
  chooseCharacter(id: string) { this.character = id; this.emit(); }
  addCharacter() {
    if (!this.draft) return;
    const id = createBrowserUuid();
    this.draft.settings.characters.push({ id, name: '', persona: '', appearance: '' });
    this.#dirty = true;
    this.chooseCharacter(id);
  }
  editCharacter(field: 'name' | 'persona' | 'appearance', text: string) {
    if (!this.activeCharacter) return;
    this.activeCharacter[field] = text;
    this.#touch();
  }
  characterInUse(id: string) { return this.episodes.some(episode => episode.characterIds.includes(id)); }
  removeCharacter(id: string) {
    if (!this.draft || this.characterInUse(id)) return;
    const { characters } = this.draft.settings;
    this.draft.settings.characters = characters.filter(person => person.id !== id);
    this.draft.references = this.draft.references.filter(ref => ref.profileId !== id);
    this.character = this.draft.settings.characters[0]?.id ?? '';
    this.#touch();
  }
  addPhotos = (person: SetCharacter, files: File[]) => this.#run(async () => {
    if (!this.draft || files.length + this.draft.references.length > EDUCATION_REFERENCE_LIMIT) throw new Error();
    const additions = [];
    for (const file of files) {
      const { image } = await read<{ image: string }>(libraryPath + '/reference', { method: 'POST', body: file });
      additions.push({ profileId: person.id, image });
    }
    this.draft.references.push(...additions);
    this.#dirty = true;
  }, 'photo');
  removePhoto(index: number) { this.draft?.references.splice(index, 1); this.#touch(); }

  openEpisode(saved?: PreparedEpisode) {
    const { id, ...draft } = saved ? structuredClone(saved) : { id: undefined, ...emptyEpisode() };
    this.episode = { id, draft, hooks: draft.adaptationHooks.join('\n') };
    this.emit();
  }
  closeEpisode = () => { this.episode = null; this.removing = null; this.emit(); };
  editEpisode(field: 'title' | 'premise' | 'conflict' | 'turningPoint' | 'resolution' | 'hooks', text: string) {
    if (!this.episode) return;
    if (field === 'hooks') {
      this.episode.hooks = text;
      this.episode.draft.adaptationHooks = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    } else this.episode.draft[field] = text;
    this.emit();
  }
  toggleCast(id: string) {
    if (!this.episode) return;
    const cast = this.episode.draft.characterIds;
    const index = cast.indexOf(id);
    if (index >= 0) cast.splice(index, 1);
    else cast.push(id);
    this.emit();
  }
  async #refreshEpisodes() {
    const id = this.selected;
    const snapshot = await read<EducationSetSnapshot>(this.#setPath());
    if (this.selected !== id) return;
    this.episodes = snapshot.episodes;
    const summary = this.sets.find(set => set.id === id);
    if (summary) summary.episodeCount = snapshot.episodes.length;
  }
  saveEpisode = () => this.#run(async () => {
    const form = this.episode;
    if (!this.selected || !form || !this.canSaveEpisode) return;
    const path = this.#setPath() + '/episodes' + (form.id ? '/' + form.id : '');
    await read(path, json(form.id ? 'PUT' : 'POST', form.draft));
    this.closeEpisode();
    await this.#refreshEpisodes();
  });
  confirmRemoval(value: StudyEducationModel['removing']) { this.removing = value; this.emit(); }
  deleteConfirmed = () => this.#run(async () => {
    if (!this.selected || !this.removing) return;
    if (this.removing === 'episode' && this.episode?.id) {
      await read(this.#setPath() + '/episodes/' + this.episode.id, { method: 'DELETE' });
      this.closeEpisode();
      await this.#refreshEpisodes();
    } else if (this.removing === 'set') {
      await read(this.#setPath(), { method: 'DELETE' });
      this.#show('', null);
      await this.#list();
    }
  });

  setGenerationCount(value: string) { this.generationCount = value; this.emit(); }
  generate = (language: string) => this.#run(async () => {
    if (!this.selected || !this.savedComicAiUrl || !this.countIsValid || this.generating) return;
    const count = Number(this.generationCount);
    const input = JSON.stringify([this.savedComicAiUrl, this.selected, count, language]);
    if (this.#generationKey?.input !== input) this.#generationKey = { input, key: createBrowserUuid() };
    const result = await read<EpisodeGeneration>(this.#setPath() + '/generate',
      json('POST', { count, language, key: this.#generationKey.key }));
    this.#generationKey = null;
    this.generation = result;
  });
  changeGeneration = (action: 'retry' | 'cancel') => this.#run(async () => {
    if (!this.generation) return;
    const result = await read<EpisodeGeneration>(this.#setPath() + '/generation/' + action, json('POST', { id: this.generation.id }));
    if (!isRunning(result)) await this.#refreshEpisodes();
    this.generation = result;
  });
  pollGeneration = async () => {
    const generation = this.generation;
    if (!generation || !isRunning(generation) || this.busy || this.#polling) return;
    const selected = this.selected;
    this.#polling = true;
    try {
      const next = await read<EpisodeGeneration>(this.#setPath() + '/generation');
      if (this.generation !== generation || this.busy || this.selected !== selected) return;
      if (!isRunning(next)) await this.#refreshEpisodes();
      if (this.generation === generation) {
        this.generation = next;
        if (this.error === 'comicaiConnection' || this.error === 'comicai') this.error = null;
      }
    } catch (error) {
      if (this.selected !== selected || this.generation !== generation) return;
      if (error instanceof Error && error.message === 'missing') this.generation = undefined;
      else this.error = error instanceof Error && error.message === 'comicai' ? 'comicai' : 'comicaiConnection';
    } finally {
      this.#polling = false;
      this.emit();
    }
  };
}

export const studyEducationModel = new StudyEducationModel();
