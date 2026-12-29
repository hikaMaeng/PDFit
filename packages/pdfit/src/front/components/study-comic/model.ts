import { comicFigureLabels, MAX_COMIC_PANELS, parseComicBalloonRects, STUDY_COMIC_IMAGE_BYTES, STUDY_COMIC_PATH, STUDY_EDUCATION_SETS_PATH,
  type ComicBalloon, type ComicAiSet, type ComicEditorSnapshot, type ComicRejectedArt, type ComicLettering, type ComicAction, type ComicBook, type ComicError, type ComicJob,
  type ComicLineEdit, type ComicPanel, type ComicPanelEdit, type ComicPipeline, type ComicSaved, type ComicSection, type ComicStatus, type ComicStoryboard, type ComicTaskStage,
  type ComicTailEdit, type ComicTailSide, type ComicTask } from '../../../common/protocol/study-comic/index.js';
import { isComicInternalBalloonPanel, parseComicBalloonEdit, readComicBalloonPanel,
  type ComicBalloonEditLine } from '../../../common/protocol/study-comic/balloonEdit.js';
import { sameSnapshot } from '../../model/sameSnapshot.js';
import { scheduleVisiblePoll } from '../../model/visiblePoll.js';
import { Emitter } from '../../model/page-translation/Emitter.js';
import type { BookMetadataRecord } from '../../api/bookMetadata.js';
import { recognizePageText } from '../../api/ocr.js';
import { pageRevisionHeaders } from '../../api/pageRevision.js';
import { StudyComicOutlineStatus } from './outlineStatus.js';
import { studyComicQueue } from './queue.js';

const knownErrors = new Set<ComicError>(['outline', 'ocr', 'length', 'config', 'comicai', 'comicaiConnection', 'educationSet', 'educationLlm', 'educationImage', 'busy', 'sourceCooldown', 'changed', 'script', 'image', 'balloons', 'balloonVision', 'upload', 'failed']);
const jsonHeaders = { 'Content-Type': 'application/json' };

async function readError(response: Response, onMissingPages?: (pages: number[]) => void): Promise<ComicError> {
  const body = await response.json().catch(() => null);
  if (body?.code === 'ocr' && Array.isArray(body.missingPages)) {
    onMissingPages?.(body.missingPages.filter((page: unknown): page is number =>
      typeof page === 'number' && Number.isSafeInteger(page) && page > 0));
  }
  return knownErrors.has(body?.code) ? body.code : 'failed';
}

type EditorPage = { from: number | null; src: string | null; file?: File; balloons?: ComicBalloon[] | null; clearInk: boolean;
  candidate?: ComicRejectedArt & { src: string; loaded: boolean; use: boolean } };
type Placement = { page: number; revision: string | null; src: string; panel: ComicPanel; line: number;
  balloons: Array<ComicBalloon | null>; clearInk: boolean };

export type ProductionReviewDraft = { panel: number; sides: Array<ComicTailSide | ''> } | { panel: number; lines: ComicBalloonEditLine[] };

function productionReviewDraft(story: ComicStoryboard, pipeline: ComicPipeline, panel: number): ProductionReviewDraft {
  const dialogue = story.panels[panel - 1]?.dialogue ?? [];
  const layout = pipeline.artifacts.layout;
  if (isComicInternalBalloonPanel(layout, panel)) {
    return { panel, lines: readComicBalloonPanel(layout, panel, dialogue, pipeline.balloonDraft)?.lines ?? [] };
  }
  return { panel, sides: dialogue.map(() => '') };
}

type ProductionCutDraft = {
  scene: string;
  lesson: string;
  dialogue: string[];
  scenario: { scene: number; action: string; dialogue: ComicLineEdit[] };
  visuals: NonNullable<ComicPanelEdit['visuals']>;
  directions: NonNullable<ComicPanelEdit['directions']>;
};

function productionCutDraft(panel: ComicPanel): ProductionCutDraft {
  return {
    scene: panel.scene, lesson: panel.lesson, dialogue: panel.dialogue.map(line => line.text),
    scenario: { scene: 0, action: '', dialogue: [] }, visuals: [], directions: [],
  };
}

function productionCutEdit(draft: ProductionCutDraft, original: ComicPanel): string | ComicPanelEdit {
  const dialogue = draft.dialogue.flatMap((text, index) =>
    text.trim() === original.dialogue[index]?.text.trim() ? [] : [{ line: index + 1, text }]);
  const lessonChanged = draft.lesson.trim() !== original.lesson.trim();
  const { scenario, visuals, directions } = draft;
  const scenarioChanged = scenario.action.trim() !== '' || scenario.dialogue.length > 0;
  if (!lessonChanged && !dialogue.length && !scenarioChanged && !visuals.length && !directions.length) return draft.scene;
  return {
    ...(draft.scene.trim() !== original.scene.trim() && { scene: draft.scene }),
    ...(lessonChanged && { lesson: draft.lesson }),
    ...(dialogue.length && { dialogue }),
    ...(scenarioChanged && { scenario: { scene: scenario.scene,
      ...(scenario.action.trim() && { action: scenario.action }),
      ...(scenario.dialogue.length && { dialogue: scenario.dialogue }) } }),
    ...(visuals.length && { visuals }), ...(directions.length && { directions }),
  };
}

class ComicSignal extends Emitter {
  changed() { this.emit(); }
}

export class StudyComicModel extends Emitter {
  readonly draftChanges = new ComicSignal();
  readonly stageChanges = new ComicSignal();
  readonly progressChanges = new ComicSignal();
  constructor(private readonly getMetadata: (id: string) => Promise<Pick<BookMetadataRecord, 'driveFileId' | 'summary'> | null> =
    async id => (await import('../../api/bookMetadata.js')).bookMetadataApi.get(id)) { super(); }
  readonly outline = new StudyComicOutlineStatus();
  #serial = 0;
  #readVersion = 0;
  #cancelPoll?: () => void;
  #stageRequest = 0;
  #stagesLoaded = false;
  #book: ComicBook | null = null;
  #driveFileId?: string;
  #sourceRevision?: string;
  #sourceOcr?: AbortController;
  #cancelSourceRetry?: () => void;
  #admissionCheck?: AbortController;
  get waitingForSource() { return this.#cancelSourceRetry !== undefined; }
  #language = 'ko';
  #manual = false;
  #editorRevision: string | null = null;
  section: ComicSection | null = null;
  status: ComicStatus | null = null;
  error: ComicError | null = null;
  missingSourcePages: number[] = [];
  readingSourcePage: number | null = null;
  processing = false;
  sourceVerified = false;
  editor: ComicStoryboard | null = null;
  editorLoading = false;
  editorSaving = false;
  editorPages: EditorPage[] = [];
  placement: Placement | null = null;
  confirmDelete = false;
  stagesOpen = false;
  stagesLoading = false;
  pipeline: ComicPipeline | null = null;
  stageEditor: { stage: ComicTaskStage; page: number; value: unknown } | null = null;
  picker: { loading: boolean; error: ComicError | null; sets: ComicAiSet[]; selected: string; comicAiConfigured: boolean;
    summary: string; savedSummary: string; summaryEdited: boolean; summaryLoading: boolean } | null = null;
  redrawIndex = 1;

  get open() {
    const job = this.status?.job;
    return this.#book !== null && Boolean(this.#manual || this.picker || this.status?.record || job?.kind === 'production' || (job?.resumable && job.hasCheckpoints));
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
  assembledPage = (page: number, revision: string) => this.#url(`/page/${page}`, revision);

  show(book: Omit<ComicBook, 'key'> & { driveFileId?: string; sourceRevision?: string }, section: ComicSection, language: string, manual = false) {
    if (this.processing && this.#book?.folder === book.folder && this.#book.filename === book.filename &&
        this.#book.key === section.key && this.#driveFileId === book.driveFileId) return;
    this.close();
    this.#book = { folder: book.folder, filename: book.filename, key: section.key };
    this.#driveFileId = book.driveFileId;
    this.#sourceRevision = book.sourceRevision;
    this.#language = language;
    this.#manual = manual;
    this.section = section;
    this.processing = true;
    this.emit();
    const serial = this.#serial;
    void this.#load(serial, true).then(() => {
      if (!manual || serial !== this.#serial) return;
      if (this.status?.job?.kind === 'production') this.toggleStages();
      else void this.edit();
    });
  }

  close = () => {
    this.#serial += 1;
    this.#cancelPoll?.();
    this.#cancelSourceRetry?.();
    this.#admissionCheck?.abort();
    this.#sourceOcr?.abort();
    this.#sourceOcr = undefined;
    this.#book = null;
    this.#driveFileId = undefined;
    this.#sourceRevision = undefined;
    this.#manual = false;
    this.section = null;
    this.status = null;
    this.error = null;
    this.missingSourcePages = [];
    this.readingSourcePage = null;
    this.#resetEditor();
    this.editorLoading = false;
    this.editorSaving = false;
    this.placement = null;
    this.confirmDelete = false;
    this.picker = null;
    this.redrawIndex = 1;
    this.stagesOpen = false;
    this.stagesLoading = false;
    this.#stagesLoaded = false;
    this.pipeline = null;
    this.stageEditor = null;
    this.processing = false;
    this.sourceVerified = false;
    this.emit();
  };

  async #load(serial: number, initial = false) {
    let changedView = false;
    const version = ++this.#readVersion;
    const current = () => serial === this.#serial && version === this.#readVersion;
    try {
      const response = await fetch(this.#url('/saved'), { cache: 'no-store' });
      if (!current()) return;
      if (!response.ok) {
        const error = await readError(response);
        if (current() && this.error !== error) { this.error = error; changedView = true; }
        return;
      }
      const saved = await response.json() as ComicSaved;
      if (!current() || !this.section) return;
      if (initial && !this.#manual && saved.progress && saved.job?.kind === 'production') {
        this.#monitorProduction(saved.job);
        return;
      }
      const previous = this.status;
      const changed = saved.record?.revision !== previous?.record?.revision;
      if (previous?.job?.id !== saved.job?.id) {
        this.#stageRequest++;
        this.stagesLoading = false;
        this.#stagesLoaded = false;
        this.pipeline = null;
      }
      // Keep the published reader stable when only task counters change.
      if (previous && sameSnapshot(previous.record, saved.record)) saved.record = previous.record;
      if (previous?.job?.production && saved.job && sameSnapshot(previous.job.production, saved.job.production)) {
        saved.job.production = previous.job.production;
      }
      const next = { ...saved, section: this.section, stale: changed || !previous ? false : previous.stale };
      changedView = this.error !== saved.error || !previous || previous.record !== saved.record
        || !!previous.progress !== !!saved.progress || previous.job?.id !== saved.job?.id
        || previous.job?.phase !== saved.job?.phase || previous.job?.kind !== saved.job?.kind
        || previous.job?.hasCheckpoints !== saved.job?.hasCheckpoints || previous.job?.resumable !== saved.job?.resumable;
      this.error = saved.error;
      if (changedView || !sameSnapshot(previous, next)) {
        this.status = next;
        if (!changedView) this.progressChanges.changed();
      }
      if (changed) this.sourceVerified = false;
      if (saved.record && !saved.progress && !this.sourceVerified) {
        void this.#checkSource(serial, saved.record.revision);
      }
      if (changed && this.#book && saved.record) this.outline.update(this.#book, Boolean(saved.record.published));
      if ((this.stagesOpen || (saved.job?.kind === 'production' && saved.progress)) && !this.stageEditor && !this.placement) void this.#loadStages();
      if (!saved.progress && initial && !this.open) {
        this.processing = false;
        if (saved.job?.resumable) await this.run('resume');
        else await this.chooseEducationSet();
      }
    } catch {
      if (current() && this.error !== 'failed') { this.error = 'failed'; changedView = true; }
    } finally {
      if (current()) {
        this.#cancelPoll?.();
        if (this.status?.progress && this.open) this.#cancelPoll = scheduleVisiblePoll(() => void this.#load(serial), 1500);
        const wasProcessing = this.processing;
        this.processing = false;
        if (changedView || wasProcessing || initial) this.emit();
      }
    }
  }

  chooseEducationSet = async () => {
    if (!this.#book || this.status?.progress || this.processing) return;
    const picker: NonNullable<StudyComicModel['picker']> = this.picker ?? { loading: true, error: null, sets: [], selected: '', comicAiConfigured: false,
      summary: '', savedSummary: '', summaryEdited: false, summaryLoading: Boolean(this.#driveFileId) };
    const opening = !this.picker;
    this.picker = picker;
    picker.loading = true;
    picker.error = null;
    this.error = null;
    this.emit();
    if (opening && this.#driveFileId) void this.#readBookSummary(this.#driveFileId, picker);
    try {
      const response = await fetch(STUDY_EDUCATION_SETS_PATH, { cache: 'no-store' });
      if (!response.ok) throw await readError(response);
      const { sets, comicAiConfigured } = await response.json() as { sets: ComicAiSet[]; comicAiConfigured: boolean };
      if (this.picker !== picker) return;
      picker.sets = sets;
      picker.comicAiConfigured = comicAiConfigured;
      const ready = sets.filter(set => set.episodeCount > 0);
      if (!ready.some(set => set.id === picker.selected)) picker.selected = ready.length === 1 ? ready[0]!.id : '';
    } catch (error) {
      if (this.picker === picker) picker.error = knownErrors.has(error as ComicError) ? error as ComicError : 'comicaiConnection';
    } finally {
      if (this.picker === picker) { picker.loading = false; this.emit(); }
    }
  };
  async #readBookSummary(id: string, picker: NonNullable<StudyComicModel['picker']>) {
    try {
      const metadata = await this.getMetadata(id);
      if (this.picker !== picker || metadata?.driveFileId !== id || typeof metadata.summary !== 'string') return;
      picker.savedSummary = Array.from(metadata.summary.trim()).slice(0, 24_000).join('');
      if (!picker.summaryEdited) picker.summary = picker.savedSummary;
    } catch { /* A book without accessible metadata can still use the chapter source. */ }
    finally { if (this.picker === picker) { picker.summaryLoading = false; this.emit(); } }
  }
  setBookSummary = (text: string) => {
    if (!this.picker || this.processing) return;
    this.picker.summary = Array.from(text).slice(0, 24_000).join('');
    this.picker.summaryEdited = true;
    this.draftChanges.changed();
  };
  get canCreateProduction() {
    const picker = this.picker;
    return Boolean(picker?.comicAiConfigured && !picker.loading && !picker.error &&
      picker.sets.some(set => set.id === picker.selected && set.episodeCount > 0) && (!picker.summaryLoading || picker.summary.trim()));
  }
  selectSet(id: string) {
    if (!this.picker?.sets.some(set => set.id === id && set.episodeCount > 0)) return;
    this.picker.selected = id;
    this.draftChanges.changed();
  }
  closePicker = () => {
    this.#cancelSourceRetry?.();
    this.#admissionCheck?.abort();
    this.picker = null;
    if (!this.open) this.close();
    else this.emit();
  };
  createProduction = async () => {
    const picker = this.picker;
    if (!picker || !this.canCreateProduction || !picker.sets.some(set => set.id === picker.selected)) return;
    const readerSummary = picker.summaryEdited ? picker.summary.trim() : '';
    const bookSummary = readerSummary || picker.savedSummary;
    await this.#submit(this.#url(), { mode: this.status?.record ? 'rewrite' : 'initial', setId: picker.selected,
      ...(bookSummary && { bookSummary, summaryOrigin: readerSummary ? 'reader' : 'metadata' }),
      language: this.#language, revision: this.status?.record?.revision ?? null }, !this.#driveFileId);
  };
  selectRedraw(index: number) {
    if (!(index >= 1 && index <= (this.status?.record?.published?.panels.length ?? 0) && Number.isInteger(index))) return;
    this.redrawIndex = index;
    this.emit();
  }
  redrawPanel = async () => {
    const { job, record } = this.status ?? {};
    if (!record?.published?.assembledPages?.length || job?.kind !== 'production' || job.phase !== 'done' ||
        !record.published.panels[this.redrawIndex - 1] || record.revision !== record.imageRevision) return;
    await this.#submit(this.#url('/pipeline/rework'), { from: job.id, stage: 'image', page: this.redrawIndex, revision: record.revision });
  };

  async #checkSource(serial: number, revision: string) {
    let stale: boolean | null = null;
    try {
      const response = await fetch(this.#url('/freshness'));
      if (response.ok) {
        const data = await response.json();
        if (typeof data?.stale === 'boolean') stale = data.stale;
      }
    } catch { /* The saved copy stays readable if the source cannot be checked. */ }
    if (serial !== this.#serial || this.status?.record?.revision !== revision) return;
    this.status.stale = stale;
    this.sourceVerified = stale !== null;
    this.emit();
  }

  edit = async () => {
    if (!this.#book || this.editorLoading) return;
    const serial = this.#serial;
    this.editorLoading = true;
    this.error = null;
    this.emit();
    try {
      const response = await fetch(this.#url('/editor'), { cache: 'no-store' });
      if (!response.ok) throw await readError(response);
      const { revision, draft, pages } = await response.json() as ComicEditorSnapshot;
      if (serial !== this.#serial) return;
      this.#resetEditor();
      this.#editorRevision = revision;
      this.editor = draft;
      this.editorPages = pages.map(({ hasImage, balloons, candidate }, index) => ({
        from: index + 1, src: hasImage && revision ? this.#url(`/editor/art/${index + 1}`, revision) : null,
        ...(candidate && revision && { candidate: { ...candidate, loaded: false, use: false,
          src: `${this.#url(`/editor/candidate/${index + 1}`, revision)}&attempt=${encodeURIComponent(candidate.attempt)}` } }),
        clearInk: true, ...((!hasImage || balloons === null) ? { balloons: null } : {}),
      }));
      this.editorPages.forEach((page, index) => { if (pages[index]?.balloons) draft.panels[index]!.balloons = pages[index]!.balloons!; });
      this.stagesOpen = false;
    } catch (error) {
      if (serial === this.#serial) this.error = typeof error === 'string' && knownErrors.has(error as ComicError) ? error as ComicError : 'failed';
    } finally {
      if (serial === this.#serial) { this.editorLoading = false; this.emit(); }
    }
  };
  #resetEditor() {
    for (const page of this.editorPages) if (page.file && page.src) URL.revokeObjectURL(page.src);
    this.editor = null;
    this.editorPages = [];
    this.#editorRevision = null;
  }
  closeEditor = () => { this.#resetEditor(); this.placement = null; this.emit(); };
  updateTitle = (title: string) => { if (this.editor && this.editor.title !== title) { this.editor.title = title; this.draftChanges.changed(); } };
  updatePanel(index: number, change: Partial<ComicPanel>) {
    const panel = this.editor?.panels[index];
    if (!panel || Object.entries(change).every(([key, value]) => sameSnapshot(panel[key as keyof ComicPanel], value))) return;
    Object.assign(panel, change);
    this.draftChanges.changed();
  }
  addPanel = (file?: File) => {
    if (!this.editor || !this.section || this.editor.panels.length >= MAX_COMIC_PANELS) return;
    if (file && !this.#validFile(file)) return;
    this.editor.panels.push({ scene: '', lesson: '', page: this.section.first, cast: [], dialogue: [] });
    this.editorPages.push({ from: null, src: file ? URL.createObjectURL(file) : null, file, clearInk: true, balloons: null });
    this.draftChanges.changed();
  };
  removePanel(index: number) {
    if (!this.editor) return;
    const page = this.editorPages[index];
    if (page?.file && page.src) URL.revokeObjectURL(page.src);
    this.editor.panels.splice(index, 1);
    this.editorPages.splice(index, 1);
    this.draftChanges.changed();
  }
  #validFile(file: File) {
    if (file.size > 0 && file.size <= STUDY_COMIC_IMAGE_BYTES) return true;
    this.error = 'upload';
    this.emit();
    return false;
  }
  uploadPage(index: number, file: File) {
    const page = this.editorPages[index];
    if (!page || !this.#validFile(file)) return;
    if (page.file && page.src) URL.revokeObjectURL(page.src);
    Object.assign(page, { file, src: URL.createObjectURL(file), balloons: null, candidate: undefined });
    this.error = null;
    this.emit();
  }
  candidateLoaded(index: number, attempt: string) {
    const candidate = this.editorPages[index]?.candidate;
    if (candidate?.attempt === attempt && !candidate.loaded) { candidate.loaded = true; this.draftChanges.changed(); }
  }
  chooseCandidate(index: number, use: boolean) {
    const candidate = this.editorPages[index]?.candidate;
    if (candidate?.loaded) { candidate.use = use; this.draftChanges.changed(); }
  }
  async saveEditor(render = false) {
    if (!this.editor || this.editorSaving) return;
    const serial = this.#serial;
    const body = new FormData();
    body.append('edit', JSON.stringify({ revision: this.#editorRevision, storyboard: this.editor, language: this.#language,
      stopActive: Boolean(this.status?.progress),
      pages: this.editorPages.map(({ from, file, balloons, clearInk, candidate }) => ({ from, upload: Boolean(file), clearInk,
        ...(candidate ? { candidate: { attempt: candidate.attempt, use: candidate.use } } : { balloons }) })) }));
    for (const page of this.editorPages) if (page.file) body.append('image', page.file);
    this.editorSaving = true;
    this.error = null;
    this.emit();
    try {
      const response = await fetch(this.#url('/editor'), { method: 'POST', body });
      if (serial !== this.#serial) return;
      if (!response.ok) { this.error = await readError(response); return; }
      this.#cancelPoll?.();
      this.closeEditor();
      await this.#load(serial);
      if (serial === this.#serial && this.#book && this.status?.record) this.outline.update(this.#book, Boolean(this.status.record.published));
      if (render && serial === this.#serial) await this.run(this.status?.job?.resumable ? 'resume' : 'render');
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) { this.editorSaving = false; this.emit(); }
    }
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
    const request = ++this.#stageRequest;
    const current = () => serial === this.#serial && request === this.#stageRequest;
    const first = !this.#stagesLoaded;
    this.stagesLoading = true;
    if (first) this.stageChanges.changed();
    let changed = false;
    try {
      const response = await fetch(this.#url('/pipeline'));
      if (!response.ok) throw new Error(await readError(response));
      const pipeline = await response.json() as ComicPipeline | null;
      if (current() && !sameSnapshot(this.pipeline, pipeline)) {
        this.pipeline = pipeline;
        changed = true;
      }
    } catch {
      if (current() && this.error !== 'failed') {
        this.error = 'failed';
        this.emit();
      }
    } finally {
      if (current()) {
        this.stagesLoading = false;
        this.#stagesLoaded = true;
        if (changed || first) this.stageChanges.changed();
      }
    }
  }

  editStage(stage: ComicTaskStage, page = 0) {
    if (stage === 'lettering') { void this.#editLettering(page); return; }
    const artifacts = this.pipeline?.artifacts;
    const story = artifacts?.storyboard as ComicStoryboard | undefined;
    if (stage === 'review' && this.pipeline?.kind === 'production' && story) {
      const issue = this.pipeline.tasks.find(task => task.stage === 'review' && task.page === page);
      this.stageEditor = { stage, page, value: productionReviewDraft(story, this.pipeline, issue?.reviewPanel ?? 1) };
      this.emit();
      return;
    }
    const panel = story?.panels[page - 1];
    const value = stage === 'image' ? panel && (this.pipeline?.kind === 'production' ? productionCutDraft(panel) : panel.scene) :
      artifacts?.[stage];
    if (!value) return;
    this.stageEditor = { stage, page, value: structuredClone(value) };
    if (stage === 'storyboard') {
      for (const panel of (this.stageEditor.value as ComicStoryboard).panels) panel.figureLabels ??= comicFigureLabels(panel);
    }
    this.emit();
  }

  setReviewPanel(panel: number) {
    const pipeline = this.pipeline;
    const story = pipeline?.artifacts.storyboard as ComicStoryboard | undefined;
    if (!pipeline || !story || this.stageEditor?.stage !== 'review') return;
    this.stageEditor.value = productionReviewDraft(story, pipeline, panel);
    this.draftChanges.changed();
  }

  balloonEdit(draft: Extract<ProductionReviewDraft, { lines: ComicBalloonEditLine[] }>) {
    const story = this.pipeline?.artifacts.storyboard as ComicStoryboard | undefined;
    const layout = this.pipeline?.artifacts.layout;
    const dialogue = story?.panels[draft.panel - 1]?.dialogue;
    if (!story || !dialogue || !this.pipeline?.tasks.some(task =>
      task.stage === 'image' && task.page === draft.panel && task.status === 'done')) return null;
    const original = readComicBalloonPanel(layout, draft.panel, dialogue, this.pipeline.balloonDraft);
    if (!original) return null;
    const lines = draft.lines.filter((line, index) => {
      const previous = original.lines[index];
      return line.slot !== previous?.slot || line.purpose !== previous.purpose || line.forceFit !== previous.forceFit;
    });
    return parseComicBalloonEdit({ panel: draft.panel, lines }, story, layout, this.pipeline.balloonDraft);
  }

  updateStageValue(path: Array<string | number>, value: unknown) {
    if (!this.stageEditor) return;
    if (path.length === 0) { this.stageEditor.value = value; this.draftChanges.changed(); return; }
    let parent = this.stageEditor.value as Record<string | number, unknown>;
    for (const key of path.slice(0, -1)) parent = parent[key] as typeof parent;
    parent[path[path.length - 1]!] = value;
    this.draftChanges.changed();
  }

  closeStageEditor = () => { this.stageEditor = null; this.emit(); };

  editPageBalloons(page: number) {
    const panel = this.editor?.panels[page - 1];
    const asset = this.editorPages[page - 1];
    if (!panel || !asset?.src) return;
    this.#place(page, null, asset.src, panel, asset.balloons === undefined ? panel.balloons ?? null : asset.balloons, asset.clearInk);
  }
  async #editLettering(page: number) {
    const serial = this.#serial;
    const panel = (this.pipeline?.artifacts.storyboard as ComicStoryboard | undefined)?.panels[page - 1];
    if (!panel || this.editorLoading) return;
    this.editorLoading = true;
    this.error = null;
    this.emit();
    try {
      const response = await fetch(this.#url(`/editor/lettering/${page}`), { cache: 'no-store' });
      if (!response.ok) { if (serial === this.#serial) this.error = await readError(response); return; }
      const { revision, balloons } = await response.json() as ComicLettering;
      if (serial === this.#serial) this.#place(page, revision, this.#url(`/editor/art/${page}`, revision), panel, balloons, true);
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) { this.editorLoading = false; this.emit(); }
    }
  }
  #place(page: number, revision: string | null, src: string, panel: ComicPanel, balloons: ComicBalloon[] | null, clearInk: boolean) {
    this.placement = { page, revision, src, panel, line: 0, balloons: panel.dialogue.map((_, index) => balloons?.[index] ?? null), clearInk };
    this.emit();
  }
  closePlacement = () => { this.placement = null; this.emit(); };
  selectBalloonLine(line: number) { if (this.placement) { this.placement.line = line; this.draftChanges.changed(); } }
  updateBalloon(rect: ComicBalloon | null, line = this.placement?.line) {
    if (this.placement && line !== undefined) { this.placement.balloons[line] = rect; this.draftChanges.changed(); }
  }
  setClearInk(value: boolean) { if (this.placement) { this.placement.clearInk = value; this.draftChanges.changed(); } }
  async savePlacement() {
    const placement = this.placement;
    if (!placement || this.editorSaving) return;
    const balloons = parseComicBalloonRects(placement.balloons, placement.panel.dialogue.length);
    if (!balloons) return;
    const { revision, page, clearInk } = placement;
    if (!revision) {
      const asset = this.editorPages[page - 1];
      if (asset) Object.assign(asset, { balloons, clearInk });
      this.closePlacement();
      return;
    }
    const serial = this.#serial;
    this.editorSaving = true;
    this.error = null;
    this.emit();
    try {
      const response = await fetch(this.#url(`/editor/lettering/${page}`), {
        method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ revision, balloons, clearInk }),
      });
      if (serial !== this.#serial) return;
      if (!response.ok) { this.error = await readError(response); return; }
      this.#cancelPoll?.();
      this.closePlacement();
      await this.#load(serial);
      if (serial === this.#serial && this.#book && this.status?.record) this.outline.update(this.#book, Boolean(this.status.record.published));
    } catch {
      if (serial === this.#serial) this.error = 'failed';
    } finally {
      if (serial === this.#serial) { this.editorSaving = false; this.emit(); }
    }
  }

  rework(task: ComicTask, edited = false, marginPanel?: number) {
    if (!this.pipeline) return;
    if (marginPanel === undefined && !edited && task.canRetry) return this.#submit(`${STUDY_COMIC_PATH}/tasks/${task.id}/retry`);
    let value = marginPanel === undefined ? edited ? this.stageEditor?.value : undefined : { marginPanel };
    if (value && task.stage === 'image' && this.pipeline.kind === 'production') {
      const panel = (this.pipeline.artifacts.storyboard as ComicStoryboard | undefined)?.panels[task.page - 1];
      if (!panel) return;
      value = productionCutEdit(value as ProductionCutDraft, panel);
    }
    if (value && marginPanel === undefined && task.stage === 'review' && this.pipeline.kind === 'production') {
      const draft = value as ProductionReviewDraft;
      if ('lines' in draft) {
        const balloonEdit = this.balloonEdit(draft);
        if (!balloonEdit) return;
        value = { balloonEdit };
      } else {
        const panel = (this.pipeline.artifacts.storyboard as ComicStoryboard | undefined)?.panels[draft.panel - 1];
        if (!panel) return;
        const lines = panel.dialogue.flatMap(({ speaker }, index) => {
          const side = draft.sides[index];
          return side ? [{ line: index + 1, speaker, side }] : [];
        });
        if (!lines.length) return;
        value = { panel: draft.panel, lines } satisfies ComicTailEdit;
      }
    }
    const body = { from: this.pipeline.id, stage: task.stage, page: task.page,
      revision: this.status?.record?.revision ?? null, value };
    return this.#submit(this.#url('/pipeline/rework'), body);
  }

  async run(mode: ComicAction['mode']) {
    const action: ComicAction = { mode, revision: this.status?.record?.revision ?? null };
    if (this.editor && (mode === 'render' || mode === 'save')) action.storyboard = { title: this.editor.title, panels: this.editor.panels };
    await this.#submit(this.#url(), { ...action, language: this.#language });
  }

  #monitorProduction(job: ComicJob) {
    this.close();
    studyComicQueue.review(job);
  }

  async #readMissingSource(book: ComicBook, serial: number) {
    const controller = new AbortController();
    this.#sourceOcr = controller;
    const revision = this.#sourceRevision;
    try {
      for (const page of this.missingSourcePages) {
        this.readingSourcePage = page;
        this.emit();
        const result = await recognizePageText(book.folder, book.filename, page - 1,
          controller.signal, undefined, revision, true);
        if (serial !== this.#serial || result.pageIndex !== page - 1 ||
            (result.source !== 'blank' && !result.text.trim())) return false;
        this.missingSourcePages = this.missingSourcePages.filter(item => item !== page);
      }
      return true;
    } catch {
      return false;
    } finally {
      if (serial === this.#serial) {
        this.#sourceOcr = undefined;
        this.readingSourcePage = null;
        this.emit();
      }
    }
  }

  #waitForSource(seconds: number) {
    return new Promise<boolean>(resolve => {
      const timer = setTimeout(() => {
        this.#cancelSourceRetry = undefined;
        resolve(true);
      }, seconds * 1000);
      this.#cancelSourceRetry = () => {
        clearTimeout(timer);
        this.#cancelSourceRetry = undefined;
        resolve(false);
      };
      this.emit();
    });
  }

  // A gateway can lose the response while the server is still admitting a job.
  // Only read this section again. Never repeat the POST on an ambiguous failure.
  async #findAdmission(serial: number, previous?: string) {
    if (serial !== this.#serial || !this.section) return false;
    const controller = this.#admissionCheck = new AbortController();
    const signal = controller.signal;
    const url = this.#url('/saved');
    const deadline = setTimeout(() => controller.abort(), 90000);
    try {
      for (const delay of [0, 5000, 10000, 15000, 20000, 25000]) {
        if (delay) await new Promise<void>(resolve => {
          const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, delay);
          const cancel = () => { clearTimeout(timer); resolve(); };
          signal.addEventListener('abort', cancel, { once: true });
        });
        if (signal.aborted || serial !== this.#serial) break;
        try {
          const response = await fetch(url, { cache: 'no-store', signal });
          if ([502, 503, 504, 524].includes(response.status)) continue;
          if (!response.ok) break;
          const saved = await response.json() as ComicSaved;
          if (signal.aborted || serial !== this.#serial) break;
          const job = saved.job;
          if (job && job.id !== previous && job.kind === 'production' && saved.progress &&
              job.section.key === this.section.key && job.section.first === this.section.first &&
              job.section.last === this.section.last) {
            this.#monitorProduction(job);
            return true;
          }
        } catch {
          if (signal.aborted || serial !== this.#serial) break;
        }
      }
    } finally {
      clearTimeout(deadline);
      if (this.#admissionCheck === controller) this.#admissionCheck = undefined;
    }
    return false;
  }

  async #submit(url: string, body?: object, recoverSource = false) {
    if (!this.#book || this.processing || this.status?.progress) return;
    const book = this.#book;
    const serial = this.#serial;
    this.error = null;
    this.missingSourcePages = [];
    this.processing = true;
    this.emit();
    const previous = this.status?.job?.id;
    const headers = recoverSource ? { ...jsonHeaders, ...pageRevisionHeaders(this.#sourceRevision) } : jsonHeaders;
    const readFailure = (response: Response) => readError(response, pages => {
      if (serial !== this.#serial || !this.section) return;
      const { first, last } = this.section;
      this.missingSourcePages = [...new Set(pages.filter(page => page >= first && page <= last))].sort((a, b) => a - b);
    });
    try {
      const request = { method: 'POST', ...(body && { headers, body: JSON.stringify(body) }) };
      let retriedSource = false, recoveredOcr = false;
      let response, error;
      for (;;) {
        response = await fetch(url, request);
        error = response.ok ? null : await readFailure(response);
        if (serial !== this.#serial) return;
        if (!recoverSource) break;
        if (!retriedSource && response.status === 503 && error === 'sourceCooldown') {
          const after = response.headers.get('Retry-After');
          if (!after || !/^[1-9]\d?$/.test(after) || Number(after) > 60) break;
          retriedSource = true;
          if (!await this.#waitForSource(Number(after)) || serial !== this.#serial) return;
          this.emit();
        } else if (!recoveredOcr && error === 'ocr' && this.missingSourcePages.length) {
          recoveredOcr = true;
          if (!await this.#readMissingSource(book, serial)) break;
        } else break;
        if (serial !== this.#serial) return;
      }
      if (response.status === 202) {
        const job = await response.json() as ComicJob;
        if (job.kind === 'production') {
          if (serial === this.#serial) this.#monitorProduction(job);
        } else {
          if (serial === this.#serial) this.close();
          studyComicQueue.admit(job);
        }
        return;
      }
      if (serial !== this.#serial) return;
      if (error) {
        if (recoverSource && error === 'failed' && [502, 503, 504, 524].includes(response.status)) {
          if (await this.#findAdmission(serial, previous) || serial !== this.#serial) return;
        }
        if (error === 'busy') {
          this.picker = null;
          await this.#load(serial);
          const job = this.status?.job;
          if (serial === this.#serial && this.status?.progress && job?.kind === 'production') {
            this.#monitorProduction(job);
            return;
          }
        }
        if (serial === this.#serial && !this.status?.progress) this.error = error;
        return;
      }
      this.picker = null;
      this.editor = null;
      await this.#load(serial);
    } catch {
      if (recoverSource && await this.#findAdmission(serial, previous)) return;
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
