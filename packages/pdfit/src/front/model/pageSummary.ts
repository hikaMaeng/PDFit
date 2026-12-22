import type { SummaryPage, SummaryStatus } from '../../common/protocol/ocr/summary.js';
import type { PageSpeechError } from '../../common/protocol/ocr/speech.js';
import { requestSummary, type SummaryOperation } from '../api/pageSummary.js';
import { pageSpeechModel } from './pageSpeech.js';

type Scope = SummaryPage & { fileRevision?: string | null };
export type PreparedSummary = { status?: SummaryStatus; error?: PageSpeechError };
type Advance = (prepared: PreparedSummary) => void;
type NextPage = {
  controller: AbortController;
  result: Promise<PreparedSummary>;
  advance: Advance;
  received: boolean;
  ended: boolean;
};

async function prepareSummary({ fileRevision, ...page }: Scope, signal: AbortSignal): Promise<PreparedSummary> {
  const status = await requestSummary(page, fileRevision, signal, 'loading');
  if (typeof status === 'string') return { error: status };
  if (status.missing.length || status.summary || signal.aborted) return { status };
  const result = await requestSummary(page, fileRevision, signal, 'generating', status)
    .catch(() => 'extraction_failed' as const);
  return typeof result === 'string' ? { status, error: result } : { status: result };
}

class PageSummaryModel {
  private scope?: Scope;
  private controller?: AbortController;
  private next?: NextPage;
  private version = 0;
  private panelVersion = 0;
  private readonly listeners = new Set<() => void>();
  private ready = new Set<string>();
  status?: SummaryStatus;
  pending?: SummaryOperation;
  draft?: string;
  error?: PageSpeechError;
  get locked() { return this.draft !== undefined; }
  get value() { return this.status?.summary; }
  get playable() { return !!this.value && !this.status?.missing.length && !this.pending && !this.locked && this.error !== 'changed'; }
  getVersion = () => this.version;
  getPanelVersion = () => this.panelVersion;
  audioReady = (id?: string) => !!id && this.ready.has(id);
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private emit(lineOnly = false) {
    if (!lineOnly) this.panelVersion++;
    this.version++;
    this.listeners.forEach(listener => listener());
  }

  show(scope?: Scope, prepared?: PreparedSummary) {
    if (scope?.folder === this.scope?.folder && scope?.filename === this.scope?.filename &&
      scope?.pageIndex === this.scope?.pageIndex && scope?.fileRevision === this.scope?.fileRevision) return;
    this.cancelNext();
    this.scope = scope;
    this.controller?.abort();
    this.status = this.draft = this.pending = this.error = undefined;
    this.ready.clear();
    if (prepared) {
      this.status = prepared.status;
      this.error = prepared.error;
      this.ready = new Set(this.value?.audioReady);
      this.emit();
    } else if (scope) void this.run('loading');
    else this.emit();
  }

  refresh = () => {
    if (this.locked || this.pending === 'generating') return;
    return this.run('loading');
  };

  edit = () => {
    if (!this.playable || !this.value) return;
    this.cancelNext();
    pageSpeechModel.reset();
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
    this.cancelNext();
    pageSpeechModel.reset();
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
      this.ready = new Set(result.summary?.audioReady);
    }
    this.emit();
  }

  cancelNext() {
    this.next?.controller.abort();
    this.next = undefined;
  }

  refreshNext() {
    const next = this.next;
    if (!next) return;
    this.cancelNext();
    pageSpeechModel.cancelPrefetch();
    this.prepareNext(next.advance);
    if (next.received) this.prefetchAudio();
    if (next.ended) this.advance();
  }

  private prepareNext(advance: Advance) {
    if (!this.scope || this.next) return;
    const controller = new AbortController();
    const scope = { ...this.scope, pageIndex: this.scope.pageIndex + 1 };
    const result = prepareSummary(scope, controller.signal).catch(() => ({ error: 'extraction_failed' as const }));
    this.next = { controller, result, advance, received: false, ended: false };
  }

  private prefetchAudio() {
    const next = this.next;
    if (!next || next.received) return;
    next.received = true;
    void next.result.then(({ status }) => {
      if (this.next !== next || !this.scope || !status?.summary || status.missing.length) return;
      const { fileRevision, ...page } = this.scope;
      pageSpeechModel.prefetch({ ...page, pageIndex: page.pageIndex + 1, revision: status.context,
        summary: status.summary, expectedScriptRevision: status.summary.scriptRevision }, fileRevision);
    });
  }

  private advance() {
    const next = this.next;
    if (!next) return false;
    next.ended = true;
    void next.result.then(prepared => {
      if (this.next !== next) return;
      this.next = undefined;
      next.advance(prepared);
    });
    return true;
  }

  read(lineId?: string, advance?: Advance) {
    if (!this.playable || !this.scope || !this.status || !this.value) return;
    const { fileRevision, ...page } = this.scope;
    const summary = this.value;
    const { scriptRevision } = summary;
    if (lineId && !summary.lineIds.includes(lineId)) return;
    if (lineId) this.cancelNext();
    void pageSpeechModel.start({ ...page, revision: this.status.context, summary,
      ...(lineId ? { fromLine: { id: lineId, scriptRevision } } : { expectedScriptRevision: scriptRevision }),
    }, fileRevision, {
      onScript: script => {
        this.ready = new Set(script.audioReady);
        this.emit(true);
        if (advance) this.prepareNext(advance);
      },
      onReceived: () => this.prefetchAudio(),
      onAudioReady: (revision, id) => {
        if (revision !== this.value?.scriptRevision) return;
        this.ready.add(id);
        this.emit(true);
      },
      onEnded: () => this.advance(),
      onFailed: () => this.cancelNext(),
    });
  }
}

export const pageSummaryModel = new PageSummaryModel();
