import { STUDY_COMIC_PATH, type ComicAction, type ComicBook, type ComicError, type ComicPanel,
  type ComicSection, type ComicStatus, type ComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';
import { StudyComicOutlineStatus } from './outlineStatus.js';

const knownErrors = new Set<ComicError>(['outline', 'ocr', 'length', 'config', 'busy', 'changed', 'script', 'image', 'failed']);
const jsonHeaders = { 'Content-Type': 'application/json' };

async function readError(response: Response): Promise<ComicError> {
  const body = await response.json().catch(() => null);
  return knownErrors.has(body?.code) ? body.code : 'failed';
}

export class StudyComicModel extends Emitter {
  readonly outline = new StudyComicOutlineStatus();
  #serial = 0;
  #poll?: ReturnType<typeof setTimeout>;
  #book: ComicBook | null = null;
  #language = 'ko';
  section: ComicSection | null = null;
  status: ComicStatus | null = null;
  error: ComicError | null = null;
  processing = false;
  editor: ComicStoryboard | null = null;
  confirmDelete = false;

  get open() { return this.#book !== null; }

  #url(suffix = '', revision?: string) {
    const query = new URLSearchParams(this.#book ?? undefined);
    if (revision) query.set('revision', revision);
    return `${STUDY_COMIC_PATH}${suffix}?${query}`;
  }

  image = (index: number, revision: string) => this.#url(`/image/${index}`, revision);

  show(book: Omit<ComicBook, 'key'>, section: ComicSection, language: string) {
    this.close();
    this.#book = { ...book, key: section.key };
    this.#language = language;
    this.section = section;
    this.processing = true;
    this.emit();
    void this.#load(this.#serial, true);
  }

  close = () => {
    this.#serial += 1;
    clearTimeout(this.#poll);
    this.#book = null;
    this.section = null;
    this.status = null;
    this.error = null;
    this.editor = null;
    this.confirmDelete = false;
    this.processing = false;
    this.emit();
  };

  async #load(serial: number, initial = false) {
    try {
      const response = await fetch(this.#url());
      if (serial !== this.#serial) return;
      if (!response.ok) {
        const error = await readError(response);
        if (serial === this.#serial) this.error = error;
        return;
      }
      const status = await response.json() as ComicStatus;
      if (serial !== this.#serial) return;
      this.status = status;
      this.section = status.section;
      this.error = status.error;
      if (status.progress) this.#poll = setTimeout(() => void this.#load(serial), 1500);
      else if (initial && !status.record && !status.error) {
        this.processing = false;
        await this.run('initial');
      }
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) {
        this.processing = false;
        this.emit();
      }
    }
  }

  edit = () => {
    const draft = this.status?.record?.draft;
    if (!draft) return;
    this.editor = structuredClone(draft);
    this.emit();
  };
  closeEditor = () => { this.editor = null; this.emit(); };
  updateTitle = (title: string) => { if (this.editor) { this.editor.title = title; this.emit(); } };
  updatePanel(index: number, change: Partial<ComicPanel>) {
    const panel = this.editor?.panels[index];
    if (!panel) return;
    Object.assign(panel, change);
    this.emit();
  }
  updatePanels(panels: ComicPanel[]) {
    if (!this.editor) return;
    this.editor.panels = panels;
    this.emit();
  }
  askDelete = (value: boolean) => { this.confirmDelete = value; this.emit(); };

  async run(mode: ComicAction['mode']) {
    if (!this.open || this.processing || this.status?.progress) return;
    const serial = this.#serial;
    const action: ComicAction = { mode, revision: this.status?.record?.revision ?? null };
    if (this.editor && (mode === 'render' || mode === 'save')) action.storyboard = { title: this.editor.title, panels: this.editor.panels };
    this.error = null;
    this.processing = true;
    this.emit();
    try {
      const response = await fetch(this.#url(), { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ ...action, language: this.#language }) });
      if (serial !== this.#serial) return;
      if (!response.ok) {
        const error = await readError(response);
        if (serial !== this.#serial) return;
        if (error === 'busy') await this.#load(serial);
        if (!this.status?.progress) this.error = error;
        return;
      }
      this.editor = null;
      await this.#load(serial);
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) {
        this.processing = false;
        this.emit();
      }
    }
  }

  remove = async () => {
    const revision = this.status?.record?.revision;
    if (!revision || this.processing || this.status?.progress) return;
    const serial = this.#serial;
    this.processing = true;
    this.emit();
    try {
      const response = await fetch(this.#url('', revision), { method: 'DELETE' });
      if (serial !== this.#serial) return;
      if (!response.ok) throw new Error(await readError(response));
      this.close();
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) {
        this.processing = false;
        this.confirmDelete = false;
        this.emit();
      }
    }
  };
}

const models = new WeakMap<object, StudyComicModel>();
export function getStudyComicModel(viewer: object) {
  let model = models.get(viewer);
  if (!model) { model = new StudyComicModel(); models.set(viewer, model); }
  return model;
}
