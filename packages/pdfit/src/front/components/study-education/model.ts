import { parseEducationCharacter, parseStudyComicAiUrl, STUDY_EDUCATION_COMICAI_PATH, type StudyComicAiSettings, STUDY_EDUCATION_PATH, STUDY_EDUCATION_PHOTO_BYTES,
  type EducationCharacterInput, type EducationSettings } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

type CharacterDraft = Omit<EducationCharacterInput, 'importance'> & { importance: string };

const toDraft = (input: EducationCharacterInput): CharacterDraft => ({
  name: input.name, persona: input.persona, appearance: input.appearance, importance: String(input.importance),
});
const blank = (): CharacterDraft => ({ name: '', persona: '', appearance: '', importance: '0' });
const json = (method: string, body: object) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export class StudyEducationModel extends Emitter {
  settings: EducationSettings | null = null;
  background = '';
  comicAiUrl = '';
  savedComicAiUrl = '';
  selected: string | null = null;
  draft = blank();
  busy = false;
  error: 'request' | 'photo' | null = null;
  removing = false;

  get active() { return this.settings?.characters.find(({ id }) => id === this.selected) ?? null; }
  get validDraft() {
    const importance = this.draft.importance.trim();
    return /^-?\d+$/.test(importance) ? parseEducationCharacter({ ...this.draft, importance: Number(importance) }) : null;
  }

  async #reload(selected: string | null) {
    const response = await fetch(STUDY_EDUCATION_PATH);
    if (!response.ok) throw new Error('Could not load education settings');
    this.settings = await response.json() as EducationSettings;
    this.background = this.settings.background;
    this.select(selected ?? this.settings.characters[0]?.id ?? null);
  }

  load = async () => {
    if (!this.settings) await this.#run(async () => {
      const response = await fetch(STUDY_EDUCATION_COMICAI_PATH);
      if (!response.ok) throw new Error('Could not load ComicAI settings');
      const { url } = await response.json() as StudyComicAiSettings;
      this.comicAiUrl = this.savedComicAiUrl = url;
      await this.#reload(this.selected);
    });
  };

  select = (id: string | null) => {
    this.selected = id;
    this.draft = this.active ? toDraft(this.active) : blank();
    this.removing = false;
    this.emit();
  };

  setComicAiUrl = (value: string) => { this.comicAiUrl = value; this.emit(); };

  get comicAiUrlChanged() { return this.comicAiUrl.trim() !== this.savedComicAiUrl; }
  get comicAiUrlValid() { return parseStudyComicAiUrl(this.comicAiUrl) !== null; }

  saveComicAiUrl = () => this.#run(async () => {
    const url = parseStudyComicAiUrl(this.comicAiUrl);
    if (url === null || url === this.savedComicAiUrl) return;
    const response = await fetch(STUDY_EDUCATION_COMICAI_PATH, json('PUT', { url }));
    if (!response.ok) throw new Error('Could not save ComicAI URL');
    this.comicAiUrl = this.savedComicAiUrl = (await response.json() as StudyComicAiSettings).url;
  });

  setBackground = (value: string) => { this.background = value; this.emit(); };
  update(field: keyof CharacterDraft, value: string) { this.draft[field] = value; this.emit(); }
  askRemove = (value: boolean) => { this.removing = value; this.emit(); };

  async #run(work: () => Promise<void>, failure: 'request' | 'photo' = 'request') {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.emit();
    try { await work(); }
    catch { this.error = failure; }
    finally { this.busy = false; this.emit(); }
  }

  saveBackground = () => this.#run(async () => {
    const response = await fetch(`${STUDY_EDUCATION_PATH}/background`, json('PUT', { background: this.background }));
    if (!response.ok || !this.settings) throw new Error('Could not save background');
    this.background = this.background.trim();
    this.settings.background = this.background;
  });

  save = async () => {
    const draft = this.validDraft;
    const selected = this.selected;
    if (!draft) return;
    await this.#run(async () => {
      const path = `${STUDY_EDUCATION_PATH}/characters${selected ? `/${selected}` : ''}`;
      const response = await fetch(path, json(selected ? 'PUT' : 'POST', draft));
      if (!response.ok) throw new Error('Could not save character');
      const { id } = await response.json() as { id: string };
      await this.#reload(id);
    });
  };

  remove = async () => {
    const selected = this.selected;
    if (!selected) return;
    await this.#run(async () => {
      const response = await fetch(`${STUDY_EDUCATION_PATH}/characters/${selected}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Could not remove character');
      await this.#reload(null);
    });
  };

  photo = (character: string, id: string) => `${STUDY_EDUCATION_PATH}/characters/${character}/photos/${id}`;

  addPhotos = async (files: File[]) => {
    const active = this.active;
    if (!active || !files.length) return;
    await this.#run(async () => {
      if (files.some((file) => file.size > STUDY_EDUCATION_PHOTO_BYTES || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) throw new Error('Unsupported photo');
      for (const file of files) {
        const response = await fetch(`${STUDY_EDUCATION_PATH}/characters/${active.id}/photos`, {
          method: 'POST', headers: { 'Content-Type': file.type }, body: file,
        });
        if (!response.ok) throw new Error('Could not add photo');
        const { id } = await response.json() as { id: string };
        active.photos.push(id);
        this.emit();
      }
    }, 'photo');
  };

  removePhoto = async (id: string) => {
    const active = this.active;
    if (!active) return;
    await this.#run(async () => {
      const response = await fetch(this.photo(active.id, id), { method: 'DELETE' });
      if (!response.ok) throw new Error('Could not remove photo');
      active.photos = active.photos.filter((photo) => photo !== id);
    });
  };
}

export const studyEducationModel = new StudyEducationModel();
