import { parseStudyComicAiUrl, STUDY_EDUCATION_COMICAI_PATH, STUDY_EDUCATION_LIBRARY_PATH } from '../../../common/protocol/study-comic/index.js';
import {
  emptyEducationSet, parseEducationSetName, validEpisodeDraft, validSetDraft,
  type ComicAiSet, type EducationSet, type EducationSetSnapshot, type EpisodeDraft, type EpisodeGeneration, type PreparedEpisode, type SetCharacter,
} from '../../../common/protocol/study-comic/education.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

type EducationError = 'request' | 'photo' | 'invalid' | 'missing' | 'busy' | 'comicai' | 'comicaiConnection' | 'educationLlm';
type EpisodeForm = { id?: string; draft: EpisodeDraft; hooks: string };
type LibrarySet = EducationSetSnapshot & { generation?: EpisodeGeneration | null };
type SavedSet = { id: string; revision: string };
type EducationSection = 'characters' | 'episodes';
const errors = new Set<string>(['invalid', 'missing', 'busy', 'comicai', 'comicaiConnection', 'educationLlm']);
const settingsPath = STUDY_EDUCATION_COMICAI_PATH;
const libraryPath = STUDY_EDUCATION_LIBRARY_PATH;
const json = (method: string, body: object) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const isRunning = (generation?: EpisodeGeneration) => generation?.status === 'queued' || generation?.status === 'running';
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
  section: EducationSection = 'characters';
  setNameForm: { mode: 'add' | 'rename'; name: string } | null = null;
  character = '';
  episodes: PreparedEpisode[] = [];
  episode: EpisodeForm | null = null;
  removing: 'set' | 'episode' | null = null;
  generationCount = '3';
  generation: EpisodeGeneration | undefined;
  generationAction: 'start' | 'retry' | 'cancel' | null = null;
  #stored: EducationSet | null = null;
  #revision?: string;
  #dirty = false;
  #generationKey: { input: string; key: string } | null = null;
  #polling = false;

  get comicAiUrlValid() { return parseStudyComicAiUrl(this.comicAiUrl) !== null; }
  get comicAiUrlChanged() { return parseStudyComicAiUrl(this.comicAiUrl) !== this.savedComicAiUrl; }
  get activeCharacter() { return this.draft?.settings.characters.find(person => person.id === this.character); }
  get canSaveSet() { return this.draft && this.#dirty && validSetDraft(this.draft); }
  get readyForEpisodes() { return this.#stored !== null && validSetDraft(this.#stored); }
  get canSaveSetName() {
    const name = parseEducationSetName(this.setNameForm?.name);
    return name !== null && (this.setNameForm?.mode === 'add' || name !== this.#stored?.name);
  }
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
    if (!this.sets.some(set => set.id === this.selected)) {
      const first = this.sets[0];
      if (first) await this.#loadSet(first.id);
      else this.#show('', null);
    }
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
    this.#dirty = false;
    this.episodes = snapshot?.episodes ?? [];
    this.section = 'characters';
    this.character = this.draft?.settings.characters[0]?.id ?? '';
    this.episode = this.removing = null;
    this.generation = snapshot?.generation ?? undefined;
  }

  #setPath() { return libraryPath + '/sets/' + this.selected; }
  async #loadSet(id: string) {
    const snapshot = await read<LibrarySet>(libraryPath + '/sets/' + id);
    this.#show(id, snapshot);
  }
  select = (id: string) => this.#run(() => this.#loadSet(id));
  chooseSection(section: EducationSection) { this.section = section; this.emit(); }

  openSetName(mode: 'add' | 'rename') {
    this.error = null;
    this.setNameForm = { mode, name: mode === 'rename' ? this.#stored?.name ?? '' : '' };
    this.emit();
  }
  changeSetName(name: string) {
    if (!this.setNameForm) return;
    this.setNameForm.name = name;
    this.emit();
  }
  closeSetName = () => { this.setNameForm = null; this.error = null; this.emit(); };
  saveSetName = () => this.#run(async () => {
    const form = this.setNameForm;
    const name = parseEducationSetName(form?.name);
    if (!form || !name || !this.canSaveSetName) return;
    if (form.mode === 'add') {
      const { id, revision } = await read<SavedSet>(libraryPath + '/sets', json('POST', { name }));
      this.sets.push({ id, name, episodeCount: 0 });
      this.#show(id, { set: emptyEducationSet(name), revision, episodes: [] });
    } else if (this.draft && this.#stored) {
      const { revision } = await read<SavedSet>(this.#setPath(), json('PATCH', { name, revision: this.#revision }));
      this.#revision = revision;
      this.draft.name = this.#stored.name = name;
      const summary = this.sets.find(set => set.id === this.selected);
      if (summary) summary.name = name;
    }
    this.setNameForm = null;
  });
  editBackground(text: string) {
    if (!this.draft) return;
    this.draft.settings.background = text;
    this.#touch();
  }
  #touch() { this.#dirty = true; this.emit(); }
  saveSet = () => this.#run(async () => {
    if (!this.draft || !this.canSaveSet) return;
    const input = structuredClone(this.draft);
    input.settings.background = input.settings.background.trim();
    for (const character of input.settings.characters) {
      character.name = character.name.trim();
      character.persona = character.persona.trim();
      character.appearance = character.appearance.trim();
    }
    const { revision } = await read<SavedSet>(this.#setPath(), json('PUT', { ...input, revision: this.#revision }));
    this.draft = input;
    this.#stored = structuredClone(input);
    this.#revision = revision;
    this.#dirty = false;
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
    if (!this.draft) return;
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
    if (!this.readyForEpisodes) return;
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
      const index = this.sets.findIndex(set => set.id === this.selected);
      this.sets = this.sets.filter(set => set.id !== this.selected);
      const next = this.sets[index] ?? this.sets.at(-1);
      this.#show('', null);
      if (next) await this.#loadSet(next.id);
    }
  });

  setGenerationCount(value: string) { this.generationCount = value; this.emit(); }
  generate = (language: string) => this.#run(async () => {
    if (!this.selected || !this.readyForEpisodes || !this.savedComicAiUrl || !this.countIsValid || this.generating) return;
    const count = Number(this.generationCount);
    const input = JSON.stringify([this.savedComicAiUrl, this.selected, count, language]);
    if (this.#generationKey?.input !== input) this.#generationKey = { input, key: createBrowserUuid() };
    this.generationAction = 'start';
    this.emit();
    try {
      this.generation = await read<EpisodeGeneration>(this.#setPath() + '/generate',
        json('POST', { count, language, key: this.#generationKey.key }));
      this.#generationKey = null;
    } finally {
      this.generationAction = null;
    }
  });
  changeGeneration = (action: 'retry' | 'cancel') => this.#run(async () => {
    if (!this.generation) return;
    this.generationAction = action;
    this.emit();
    try {
      this.generation = await read<EpisodeGeneration>(this.#setPath() + '/generation/' + action, json('POST', { id: this.generation.id }));
      if (this.generation.status === 'succeeded') await this.#refreshEpisodes();
    } finally {
      this.generationAction = null;
    }
  });
  pollGeneration = async () => {
    const generation = this.generation;
    if (!generation || !isRunning(generation) || this.busy || this.#polling) return;
    const selected = this.selected;
    this.#polling = true;
    let changed = false;
    try {
      const next = await read<EpisodeGeneration>(this.#setPath() + '/generation');
      if (this.generation !== generation || this.busy || this.selected !== selected) return;
      if (!isRunning(next)) await this.#refreshEpisodes();
      if (this.generation === generation) {
        const recovered = this.error === 'comicaiConnection' || this.error === 'comicai';
        changed = recovered || JSON.stringify(generation) !== JSON.stringify(next);
        if (changed) this.generation = next;
        if (recovered) this.error = null;
      }
    } catch (error) {
      if (this.selected !== selected || this.generation !== generation) return;
      if (error instanceof Error && error.message === 'missing') {
        this.generation = undefined;
        changed = true;
      } else {
        const reason = error instanceof Error && error.message === 'comicai' ? 'comicai' : 'comicaiConnection';
        changed = this.error !== reason;
        this.error = reason;
      }
    } finally {
      this.#polling = false;
      if (changed) this.emit();
    }
  };
}

export const studyEducationModel = new StudyEducationModel();
