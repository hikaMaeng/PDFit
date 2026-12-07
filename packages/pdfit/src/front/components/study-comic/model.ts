import { comicFigureLabels, STUDY_COMIC_PATH, type ComicAction, type ComicBook, type ComicError, type ComicJob,
  type ComicPanel, type ComicPipeline, type ComicSaved, type ComicSection, type ComicStatus, type ComicStoryboard, type ComicTaskStage,
  type ComicTask } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';
import { StudyComicOutlineStatus } from './outlineStatus.js';
import { studyComicQueue } from './queue.js';

const knownErrors = new Set<ComicError>(['outline', 'ocr', 'length', 'config', 'busy', 'changed', 'script', 'image', 'balloons', 'failed']);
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
  sourceVerified = false;
  editor: ComicStoryboard | null = null;
  confirmDelete = false;
  stagesOpen = false;
  stagesLoading = false;
  pipeline: ComicPipeline | null = null;
  stageEditor: { stage: ComicTaskStage; page: number; value: unknown } | null = null;

  get open() {
    const job = this.status?.job;
    return this.#book !== null && Boolean(this.status?.record || (job?.resumable && job.hasCheckpoints));
  }
  get entryNotice(): ComicError | null {
    return this.open ? null : this.error ?? (this.status?.progress ? 'busy' : null);
  }

  #url(suffix = '', revision?: string) {
    const query = new URLSearchParams(this.#book ?? undefined);
    if (revision) query.set('revision', revision);
    return `${STUDY_COMIC_PATH}${suffix}?${query}`;
  }

  image = (index: number, revision: string) => this.#url(`/image/${index}`, revision);

  show(book: Omit<ComicBook, 'key'>, section: ComicSection, language: string) {
    if (this.processing && this.#book?.folder === book.folder && this.#book.filename === book.filename &&
        this.#book.key === section.key) return;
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
    this.stagesOpen = false;
    this.stagesLoading = false;
    this.pipeline = null;
    this.stageEditor = null;
    this.processing = false;
    this.sourceVerified = false;
    this.emit();
  };

  async #load(serial: number, initial = false) {
    try {
      const response = await fetch(this.#url('/saved'), { cache: 'no-store' });
      if (serial !== this.#serial) return;
      if (!response.ok) {
        const error = await readError(response);
        if (serial === this.#serial) this.error = error;
        return;
      }
      const saved = await response.json() as ComicSaved;
      if (serial !== this.#serial || !this.section) return;
      const changed = saved.record?.revision !== this.status?.record?.revision;
      this.status = { ...saved, section: this.section, stale: changed ? false : this.status?.stale ?? false };
      this.error = saved.error;
      if (changed) this.sourceVerified = false;
      if (saved.record && !saved.progress && !this.sourceVerified) {
        void this.#checkSource(serial, saved.record.revision);
      }
      if (saved.progress) {
        if (this.open) this.#poll = setTimeout(() => void this.#load(serial), 1500);
      } else if (this.stagesOpen && !this.stageEditor) void this.#loadStages();
      else if (initial && !this.open) {
        this.processing = false;
        await this.run(saved.job?.resumable ? 'resume' : 'initial');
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

  async #checkSource(serial: number, revision: string) {
    try {
      const response = await fetch(this.#url('/freshness'));
      if (!response.ok) return;
      const { stale } = await response.json() as { stale: boolean };
      if (serial !== this.#serial || this.status?.record?.revision !== revision) return;
      this.status.stale = stale;
      this.sourceVerified = true;
      this.emit();
    } catch { /* The saved copy stays readable if the source cannot be checked. */ }
  }

  edit = () => {
    const draft = this.status?.record?.draft;
    if (!draft) return;
    this.editor = structuredClone(draft);
    this.stagesOpen = false;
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

  toggleStages = () => {
    this.stagesOpen = !this.stagesOpen;
    this.stageEditor = null;
    this.emit();
    if (this.stagesOpen) void this.#loadStages();
  };

  async #loadStages() {
    if (this.stagesLoading) return;
    const serial = this.#serial;
    this.stagesLoading = true;
    this.emit();
    try {
      const response = await fetch(this.#url('/pipeline'));
      if (!response.ok) throw new Error(await readError(response));
      const pipeline = await response.json() as ComicPipeline | null;
      if (serial === this.#serial) this.pipeline = pipeline;
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) { this.stagesLoading = false; this.emit(); }
    }
  }

  editStage(stage: ComicTaskStage, page = 0) {
    const artifacts = this.pipeline?.artifacts;
    const value = stage === 'image' ? (artifacts?.storyboard as ComicStoryboard | undefined)?.panels[page - 1]?.scene : artifacts?.[stage];
    if (!value) return;
    this.stageEditor = { stage, page, value: structuredClone(value) };
    if (stage === 'storyboard') {
      for (const panel of (this.stageEditor.value as ComicStoryboard).panels) panel.figureLabels ??= comicFigureLabels(panel);
    }
    this.emit();
  }

  updateStageValue(path: Array<string | number>, value: unknown) {
    if (!this.stageEditor) return;
    if (path.length === 0) { this.stageEditor.value = value; this.emit(); return; }
    let parent = this.stageEditor.value as Record<string | number, unknown>;
    for (const key of path.slice(0, -1)) parent = parent[key] as typeof parent;
    parent[path[path.length - 1]!] = value;
    this.emit();
  }

  closeStageEditor = () => { this.stageEditor = null; this.emit(); };

  rework(task: ComicTask, edited = false) {
    if (!this.pipeline) return;
    if (!edited && task.canRetry) return this.#submit(`${STUDY_COMIC_PATH}/tasks/${task.id}/retry`);
    const body = { from: this.pipeline.id, stage: task.stage, page: task.page,
      revision: this.status?.record?.revision ?? null, value: edited ? this.stageEditor?.value : undefined };
    return this.#submit(this.#url('/pipeline/rework'), body);
  }

  async run(mode: ComicAction['mode']) {
    const action: ComicAction = { mode, revision: this.status?.record?.revision ?? null };
    if (this.editor && (mode === 'render' || mode === 'save')) action.storyboard = { title: this.editor.title, panels: this.editor.panels };
    await this.#submit(this.#url(), { ...action, language: this.#language });
  }

  async #submit(url: string, body?: object) {
    if (!this.#book || this.processing || this.status?.progress) return;
    const serial = this.#serial;
    this.error = null;
    this.processing = true;
    this.emit();
    try {
      const response = await fetch(url, { method: 'POST', ...(body && { headers: jsonHeaders, body: JSON.stringify(body) }) });
      if (response.status === 202) {
        const job = await response.json() as ComicJob;
        if (serial === this.#serial) this.close();
        studyComicQueue.admit(job);
        return;
      }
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
    const book = this.#book;
    if (!revision || !book || this.processing || this.status?.progress) return;
    const serial = this.#serial;
    this.processing = true;
    this.emit();
    try {
      const response = await fetch(this.#url('', revision), { method: 'DELETE' });
      if (!response.ok) throw new Error(await readError(response));
      this.outline.removed(book);
      if (serial === this.#serial) this.close();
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
