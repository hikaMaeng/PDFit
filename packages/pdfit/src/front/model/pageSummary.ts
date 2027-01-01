import type { SummaryPage, SummaryStatus } from '../../common/protocol/ocr/summary.js';
import type { PageSpeechError } from '../../common/protocol/ocr/speech.js';
import { requestSummary, type SummaryOperation } from '../api/pageSummary.js';

type Scope = SummaryPage & { fileRevision?: string | null };
class PageSummaryModel {
  private scope?: Scope;
  private controller?: AbortController;
  private version = 0;
  private panelVersion = 0;
  private readonly listeners = new Set<() => void>();
  status?: SummaryStatus;
  pending?: SummaryOperation;
  draft?: string;
  error?: PageSpeechError;
  get locked() { return this.draft !== undefined; }
  get value() { return this.status?.summary; }
  get editable() { return !!this.value && !this.status?.missing.length && !this.pending && !this.locked && this.error !== 'changed'; }
  getVersion = () => this.version;
  getPanelVersion = () => this.panelVersion;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private emit(lineOnly = false) {
    if (!lineOnly) this.panelVersion++;
    this.version++;
    this.listeners.forEach(listener => listener());
  }

  show(scope?: Scope) {
    if (scope?.folder === this.scope?.folder && scope?.filename === this.scope?.filename &&
      scope?.pageIndex === this.scope?.pageIndex && scope?.fileRevision === this.scope?.fileRevision) return;
    this.scope = scope;
    this.controller?.abort();
    this.status = this.draft = this.pending = this.error = undefined;
    if (scope) void this.run('loading');
    else this.emit();
  }

  refresh = () => {
    if (this.locked || this.pending === 'generating') return;
    return this.run('loading');
  };

  edit = () => {
    if (!this.editable || !this.value) return;
    this.error = undefined;
    this.draft = this.value.sentences.join('\n');
    this.emit();
  };

  change(text: string) {
    if (!this.locked || this.pending) return;
    this.draft = text;
    this.emit(true);
  }

  cancel = () => {
    if (this.pending) return;
    this.draft = undefined;
    void this.refresh();
  };

  save = () => {
    if (!this.pending && this.draft?.trim() && this.error !== 'changed') return this.run('saving');
  };

  generate = () => {
    if (this.pending || !this.status || this.status.missing.length || this.locked || this.error === 'changed') return;
    return this.run('generating');
  };

  private async run(action: SummaryOperation) {
    if (!this.scope) return;
    this.controller?.abort();
    const { signal } = this.controller = new AbortController();
    const { fileRevision, ...page } = this.scope;
    this.pending = action;
    this.error = undefined;
    this.emit();
    const result = await requestSummary(page, fileRevision, signal, action, this.status, this.draft)
      .catch(() => 'extraction_failed' as const);
    if (signal.aborted) return;
    this.pending = undefined;
    if (typeof result === 'string') this.error = result;
    else {
      this.draft = undefined;
      this.status = result;
    }
    this.emit();
  }

}

export const pageSummaryModel = new PageSummaryModel();
