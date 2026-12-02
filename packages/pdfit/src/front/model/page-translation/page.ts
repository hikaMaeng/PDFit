import { getPageTranslation, translatePage } from '../../api/pageTranslation.js';
import { getCachedPageText, recognizePageText, type PageOcrResult } from '../../api/ocr.js';
import type { SavedTranslation, TranslationError, TranslationInput, TranslationLanguages, TranslationPage } from '../../../common/protocol/page-translation/index.js';
import { Emitter } from './Emitter.js';

type OcrStatus = 'checking' | 'missing' | 'ready' | 'scanning' | 'failed';

class TranslationOutput extends Emitter {
  saved: SavedTranslation | null = null;
  partial = '';
  targetLanguage: TranslationLanguages['target'] | undefined;

  update(saved: SavedTranslation | null, targetLanguage?: TranslationLanguages['target']) {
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
  phase: 'starting' | 'queued' | 'running' | null = null;
  error: TranslationError | null = null;
  private lookup?: AbortController;
  private ocrRequest?: AbortController;

  constructor(readonly target: TranslationPage, private readonly revision: string | null | undefined,
    private readonly signal: AbortSignal, private readonly readLanguages: () => (languages: TranslationLanguages) => void) {
    super();
  }

  load = async () => {
    if (this.phase) return;
    this.lookup?.abort();
    const controller = new AbortController();
    this.lookup = controller;
    const signal = AbortSignal.any([controller.signal, this.signal, AbortSignal.timeout(15_000)]);
    const acceptLanguages = this.readLanguages();
    this.loading = true;
    this.emit();
    try {
      const { languages, translation } = await getPageTranslation(this.target, signal);
      if (signal.aborted) return;
      acceptLanguages(languages);
      const input = translation?.input;
      this.mode = input?.mode ?? 'ocr';
      this.draft = input?.mode === 'manual' ? input.text : '';
      this.error = null;
      this.loaded = true;
      this.output.update(translation);
    } catch {
      if (!controller.signal.aborted && !this.signal.aborted) this.loaded = false;
    } finally {
      if (this.lookup === controller) {
        this.loading = false;
        this.emit();
      }
    }
  };

  checkOcr = () => this.readOcr(false);
  scanOcr = () => { this.mode = 'ocr'; void this.readOcr(true); };

  private async readOcr(scan: boolean) {
    if (this.ocr === 'scanning') return;
    this.ocrRequest?.abort();
    const controller = new AbortController();
    this.ocrRequest = controller;
    const signal = AbortSignal.any([this.signal, controller.signal]);
    const { folder, filename, page } = this.target;
    this.ocr = scan ? 'scanning' : 'checking';
    this.emit();
    let result: PageOcrResult | null;
    try {
      result = scan ? await recognizePageText(folder, filename, page - 1, signal, undefined, this.revision, true)
        : await getCachedPageText(folder, filename, page - 1, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
    } catch {
      if (!signal.aborted) { this.ocr = 'failed'; this.emit(); }
      return;
    }
    if (signal.aborted) return;
    this.ocr = result && result.source !== 'none' && result.text.trim() ? 'ready' : scan ? 'failed' : 'missing';
    if (this.ocr === 'ready' && this.error === 'ocr_required') this.error = null;
    this.emit();
  }

  setMode(mode: TranslationInput['mode']) {
    this.mode = mode;
    this.emit();
  }

  setDraft(draft: string) {
    this.draft = draft;
    this.emit();
  }

  get canTranslate() {
    return this.loaded && !this.loading && !this.phase && (this.mode === 'ocr' ? this.ocr === 'ready' : Boolean(this.draft.trim()));
  }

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
        if (event.type === 'saved') this.output.update(event.translation);
        if (event.type === 'error') {
          this.error = event.error;
          if (event.error === 'ocr_required') this.ocr = 'missing';
        }
      });
    } catch {
      if (!this.signal.aborted) this.error = 'failed';
    } finally {
      this.phase = null;
      if (this.error) this.output.update(this.output.saved);
      this.emit();
    }
  }
}
