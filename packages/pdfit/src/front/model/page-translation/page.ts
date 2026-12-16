import { getPageTranslation, savePageTranslation, translatePage } from '../../api/pageTranslation.js';
import { getCachedPageText, recognizePageText } from '../../api/ocr.js';
import { isEditableTranslationMarkdown, type SavedTranslation, type TranslationError, type TranslationInput, type TranslationLanguages,
  type TranslationPage, type TranslationResultEdit } from '../../../common/protocol/page-translation/index.js';
import { sameSnapshot } from '../sameSnapshot.js';
import { Emitter } from './Emitter.js';

type OcrStatus = 'checking' | 'missing' | 'ready' | 'scanning' | 'failed';

class TranslationOutput extends Emitter {
  saved: SavedTranslation | null = null;
  partial = '';
  targetLanguage: TranslationLanguages['target'] | undefined;

  update(saved: SavedTranslation | null, targetLanguage?: TranslationLanguages['target']) {
    if (!this.partial && this.targetLanguage === targetLanguage && sameSnapshot(this.saved, saved)) return;
    this.saved = saved;
    this.partial = '';
    this.targetLanguage = targetLanguage;
    this.emit();
  }

  append(text: string) {
    this.partial += text;
    this.emit();
  }
}

export class TranslationPageModel extends Emitter {
  readonly output = new TranslationOutput();
  mode: TranslationInput['mode'] = 'ocr';
  draft = '';
  ocr: OcrStatus = 'checking';
  loaded = false;
  loading = true;
  loadFailed = false;
  phase: 'starting' | 'queued' | 'running' | null = null;
  error: TranslationError | null = null;
  resultEdit: TranslationResultEdit | null = null;
  resultSaving = false;
  resultError: 'busy' | 'result_changed' | 'page_changed' | 'failed' | null = null;
  private lookupInFlight = false;
  private lookupVersion = 0;
  private lookupQueued = false;
  private lookupAfterTranslation = false;
  private translationVersion = 0;
  private ocrRequest?: AbortController;
  private ocrVersion = 0;
  private ocrQueued = false;
  private bodyVersion = 0;
  private modeEdited = false;
  private draftEdited = false;

  constructor(readonly target: TranslationPage, private readonly revision: string | null | undefined,
    private readonly origin: string, private readonly signal: AbortSignal,
    private readonly readLanguages: () => (languages: TranslationLanguages) => void) {
    super();
  }

  getBodyVersion = () => this.bodyVersion;
  getDraft = () => this.draft;
  getResultMarkdown = () => this.resultEdit?.markdown;
  getRefreshing = () => this.loading || this.ocr === 'checking';

  protected override emit() {
    this.bodyVersion += 1;
    super.emit();
  }

  invalidate(visible: boolean, resultChanged = true) {
    this.lookupVersion += 1;
    if (this.phase && resultChanged) {
      this.lookupAfterTranslation = visible;
      return;
    }
    this.lookupQueued = visible;
    if (visible) void this.load();
  }

  load = async () => {
    if (this.lookupInFlight || this.signal.aborted) return;
    this.lookupInFlight = true;
    this.lookupQueued = false;
    const version = this.lookupVersion;
    const translationVersion = this.translationVersion;
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(15_000)]);
    const acceptLanguages = this.readLanguages();
    this.loading = true;
    this.emit();
    try {
      const { languages, translation } = await getPageTranslation(this.target, signal, this.revision);
      if (signal.aborted || version !== this.lookupVersion) return;
      acceptLanguages(languages);
      if (!this.phase && !this.resultSaving && translationVersion === this.translationVersion) {
        this.applyInput(translation);
        if (!sameSnapshot(this.output.saved, translation)) this.error = null;
        this.output.update(translation);
      }
      this.loadFailed = false;
      this.loaded = true;
    } catch {
      if (!this.signal.aborted && version === this.lookupVersion) this.loadFailed = true;
    } finally {
      this.lookupInFlight = false;
      this.loading = false;
      if (this.lookupQueued && !this.signal.aborted) void this.load();
      else this.emit();
    }
  };

  checkOcr = () => this.readOcr(false);
  scanOcr = () => { this.setMode('ocr'); void this.readOcr(true); };

  invalidateOcr() {
    this.ocrVersion += 1;
    this.ocrQueued = true;
    void this.readOcr(false);
  }

  private async readOcr(scan: boolean) {
    if (this.ocr === 'scanning' || (!scan && this.ocrRequest) || this.signal.aborted) return;
    this.ocrRequest?.abort();
    const controller = new AbortController();
    this.ocrRequest = controller;
    this.ocrQueued = false;
    const version = this.ocrVersion;
    const signal = AbortSignal.any([this.signal, controller.signal]);
    const { folder, filename, page } = this.target;
    if (scan) { this.ocr = 'scanning'; this.emit(); }
    try {
      const result = scan ? await recognizePageText(folder, filename, page - 1, signal, undefined, this.revision, true)
        : await getCachedPageText(folder, filename, page - 1, AbortSignal.any([signal, AbortSignal.timeout(15_000)]), this.revision);
      if (signal.aborted || version !== this.ocrVersion) return;
      this.ocr = result && result.source !== 'none' && result.text.trim() ? 'ready' : scan ? 'failed' : 'missing';
      if (this.ocr === 'ready' && this.error === 'ocr_required') this.error = null;
    } catch {
      if (!signal.aborted && version === this.ocrVersion) this.ocr = 'failed';
    } finally {
      if (this.ocrRequest === controller) {
        this.ocrRequest = undefined;
        if (this.ocrQueued && !this.signal.aborted) {
          if (this.ocr === 'scanning') this.ocr = 'checking';
          void this.readOcr(false);
        } else this.emit();
      }
    }
  }

  private applyInput(translation: SavedTranslation | null) {
    const input = translation?.input;
    const mode = input?.mode ?? 'ocr';
    const draft = input?.mode === 'manual' ? input.text : '';
    if (!this.modeEdited) this.mode = mode;
    if (!this.draftEdited) this.draft = draft;
    this.modeEdited = mode !== this.mode;
    this.draftEdited = draft !== this.draft;
  }

  setMode(mode: TranslationInput['mode']) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.modeEdited = mode !== (this.output.saved?.input?.mode ?? 'ocr');
    this.emit();
  }

  setDraft(draft: string) {
    if (this.draft === draft) return;
    this.draft = draft;
    const saved = this.output.saved?.input;
    this.draftEdited = draft !== (saved?.mode === 'manual' ? saved.text : '');
    // Only the editor and the submit button depend on the draft.
    super.emit();
  }

  get canTranslate() {
    return this.loaded && !this.loading && !this.phase && !this.resultEdit &&
      (this.mode === 'ocr' ? this.ocr === 'ready' : Boolean(this.draft.trim()));
  }

  get canEditResult() {
    return this.loaded && !this.phase && !this.resultEdit;
  }

  get canSaveResult() {
    return !this.resultSaving && isEditableTranslationMarkdown(this.resultEdit?.markdown);
  }

  beginResultEdit = () => {
    if (!this.canEditResult) return;
    const previousMarkdown = this.output.saved?.markdown ?? null;
    this.resultEdit = { markdown: previousMarkdown ?? '', previousMarkdown };
    this.emit();
  };

  setResultMarkdown(markdown: string) {
    if (!this.resultEdit || this.resultSaving || this.resultEdit.markdown === markdown) return;
    this.resultEdit.markdown = markdown;
    super.emit();
  }

  cancelResultEdit = () => {
    if (!this.resultEdit || this.resultSaving) return;
    this.resultEdit = null;
    this.resultError = null;
    this.emit();
  };

  saveResultEdit = async () => {
    const edit = this.resultEdit;
    if (!edit || !this.canSaveResult || this.signal.aborted) return;
    this.resultSaving = true;
    this.resultError = null;
    this.emit();
    try {
      const signal = AbortSignal.any([this.signal, AbortSignal.timeout(15_000)]);
      const result = await savePageTranslation(this.target, edit, this.revision, signal, this.origin);
      if (this.signal.aborted) return;
      if (result.translation) {
        this.error = null;
        this.output.update(result.translation);
        this.resultEdit = null;
      } else this.resultError = result.error;
    } catch {
      if (!this.signal.aborted) this.resultError = 'failed';
    } finally {
      this.resultSaving = false;
      this.translationVersion += 1;
      if (!this.signal.aborted) {
        this.emit();
        this.invalidate(true);
      }
    }
  };

  async translate(languages: TranslationLanguages) {
    if (!this.canTranslate) return;
    const input: TranslationInput = this.mode === 'manual' ? { mode: 'manual', text: this.draft } : { mode: 'ocr' };
    this.error = null;
    this.phase = 'starting';
    this.output.update(this.output.saved, languages.target);
    this.emit();
    try {
      await translatePage({ ...this.target, languages, input }, this.revision, this.signal, (event) => {
        if (event.type === 'progress') { this.phase = event.phase; this.emit(); }
        if (event.type === 'delta') this.output.append(event.text);
        if (event.type === 'saved') {
          // Keep character edits and mode changes made after submission.
          if (this.mode === input.mode) this.modeEdited = false;
          if (input.mode === 'manual' && this.draft === input.text) this.draftEdited = false;
          this.output.update(event.translation);
        }
        if (event.type === 'error') {
          this.error = event.error;
          if (event.error === 'ocr_required') this.ocr = 'missing';
        }
      }, this.origin);
    } catch {
      if (!this.signal.aborted) this.error = 'failed';
    } finally {
      this.translationVersion += 1;
      this.phase = null;
      if (this.error) this.output.update(this.output.saved);
      if (this.lookupAfterTranslation) {
        this.lookupAfterTranslation = false;
        this.invalidate(true);
      } else this.emit();
    }
  }
}
