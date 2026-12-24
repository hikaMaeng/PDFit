import { parsePageSpeechSentences, type PageSpeechError, type PageSpeechRequest, type PageSpeechScript, type SpeechLineEdit, type StoredPageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { fetchPageSpeechScript, managePageSpeechScript } from '../api/pageSpeech.js';
import { refreshExistingOcrScan } from './ocrScanModel.js';

type Scope = { input: PageSpeechRequest; fileRevision?: string | null; key: string };
type Operation = 'loading' | 'generating' | 'saving' | 'deleting' | 'clearingAudio';
type DraftLine = SpeechLineEdit & { key: number };

const keyFor = ({ folder, filename, pageIndex, revision }: PageSpeechRequest, fileRevision?: string | null) =>
  JSON.stringify([folder, filename, pageIndex, revision, fileRevision]);

class PageSpeechScriptModel {
  value?: StoredPageSpeechScript;
  cached = true;
  draft?: DraftLine[];
  confirming = false;
  pending?: Operation;
  error?: PageSpeechError;
  private scope?: Scope;
  private request?: AbortController;
  private version = 0;
  private panelVersion = 0;
  private audioIds?: string[];
  private readyIds = new Set<string>();
  private draftKey = 0;
  private readonly listeners = new Set<() => void>();

  get locked() { return this.draft !== undefined || this.confirming || this.pending === 'saving' || this.pending === 'deleting' || this.pending === 'clearingAudio'; }
  getLocked = () => this.locked;
  private generation?: Promise<string | undefined>;
  get generating() { return this.pending === 'generating' ? this.generation : undefined; }
  getHasScript = () => !!this.value?.sentences;
  get canSave() {
    const draft = this.draft;
    if (!draft || !parsePageSpeechSentences(draft.map(({ text }) => text))) return false;
    return draft.length !== this.value?.sentences?.length || draft.some(({ id, text }, index) =>
      id !== this.value?.lineIds?.[index] || text !== this.value?.sentences?.[index]);
  }
  getVersion = () => this.version;
  getPanelVersion = () => this.panelVersion;
  audioReady = (id?: string) => !!id && this.readyIds.has(id);
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(lineOnly = false) {
    if (this.audioIds !== this.value?.audioReady) {
      this.audioIds = this.value?.audioReady;
      this.readyIds = new Set(this.audioIds);
    }
    if (!lineOnly) this.panelVersion++;
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  show(input?: PageSpeechRequest, fileRevision?: string | null) {
    const key = input && keyFor(input, fileRevision);
    if (key === this.scope?.key) return;
    this.request?.abort();
    this.request = undefined;
    this.scope = input && key ? { input, fileRevision, key } : undefined;
    this.value = this.draft = this.pending = this.error = undefined;
    this.confirming = false;
    this.cached = true;
    this.emit();
    if (this.scope) void this.load();
  }

  clearError() {
    if (!this.error) return;
    this.error = undefined;
    this.emit();
  }

  load = () => {
    if (this.value) return;
    return this.run('loading', ({ input, fileRevision }, signal) =>
      managePageSpeechScript(input, fileRevision, 'status', signal));
  };

  /** Read the script again after it was changed outside this panel. */
  refresh() {
    if (this.getLocked() || this.pending) return;
    this.value = undefined;
    return this.load();
  }

  receive(input: PageSpeechRequest, fileRevision: string | null | undefined, script: PageSpeechScript) {
    if (keyFor(input, fileRevision) !== this.scope?.key || this.locked) return;
    this.request?.abort();
    this.request = undefined;
    this.pending = this.error = undefined;
    this.value = script;
    this.cached = script.cached;
    if (!script.cached) refreshExistingOcrScan(input, true);
    this.emit();
  }

  markAudioReady(scriptRevision: string, id: string) {
    const value = this.value;
    if (value?.scriptRevision !== scriptRevision || value.audioReady?.includes(id)) return;
    value.audioReady = [...(value.audioReady ?? []), id];
    if (this.scope && (value.audioReady.length === 1 || value.audioReady.length === value.sentences?.length)) {
      refreshExistingOcrScan(this.scope.input, true);
    }
    this.emit(true);
  }

  beginEdit = () => {
    if (this.pending || !this.value?.sentences) return;
    this.error = undefined;
    this.draft = this.value.sentences.map((text, index) => ({ text, id: this.value?.lineIds?.[index], key: this.draftKey++ }));
    this.emit();
  };

  changeLine(index: number, text: string) {
    const line = this.draft?.[index];
    if (this.pending || !line || line.text === text) return;
    line.text = text;
    this.emit(true);
  }

  insertLine(index: number) {
    if (this.pending || !this.draft) return;
    this.draft.splice(index, 0, { text: '', key: this.draftKey++ });
    this.emit();
  }

  removeLine(index: number) {
    if (this.pending || !this.draft) return;
    this.draft.splice(index, 1);
    this.emit();
  };

  confirmDelete = () => {
    if (this.pending || !this.value?.sentences) return;
    this.error = undefined;
    this.confirming = true;
    this.emit();
  };

  cancel = () => {
    if (this.pending) return;
    this.draft = this.error = undefined;
    this.confirming = false;
    this.emit();
  };

  generate = () => {
    if (this.pending || this.getHasScript()) return this.generating;
    this.generation = this.run('generating', ({ input, fileRevision }, signal) => fetchPageSpeechScript(input, fileRevision, signal));
    return this.generation;
  };

  save = () => {
    const scriptRevision = this.value?.scriptRevision;
    if (!this.draft || !this.canSave || !scriptRevision) return;
    const lines = this.draft.map(({ id, text }) => ({ id, text }));
    return this.run('saving', ({ input, fileRevision }, signal) =>
      managePageSpeechScript({ ...input, scriptRevision, lines }, fileRevision, 'edit', signal));
  };

  clearAudio(id: string) {
    const scriptRevision = this.value?.scriptRevision;
    if (this.locked || !scriptRevision || !this.value?.audioReady?.includes(id)) return;
    return this.run('clearingAudio', ({ input, fileRevision }, signal) =>
      managePageSpeechScript({ ...input, scriptRevision, clearAudioId: id }, fileRevision, 'edit', signal));
  }

  remove = () => {
    const scriptRevision = this.value?.scriptRevision;
    if (!this.confirming || !scriptRevision) return;
    return this.run('deleting', ({ input, fileRevision }, signal) =>
      managePageSpeechScript({ ...input, scriptRevision }, fileRevision, 'delete', signal));
  };

  private async run(operation: Operation, work: (scope: Scope, signal: AbortSignal) =>
    Promise<{ script: StoredPageSpeechScript; error?: never } | { error: PageSpeechError; script?: never }>) {
    if (!this.scope || this.pending) return;
    const request = new AbortController();
    this.request = request;
    this.pending = operation;
    this.error = undefined;
    this.emit();
    const result = await work(this.scope, request.signal).catch(() => ({ error: 'speech_failed' } as const));
    if (request !== this.request || request.signal.aborted) return;
    this.request = undefined;
    this.pending = undefined;
    if (result.error) this.error = result.error;
    else {
      this.value = result.script;
      this.cached = operation !== 'generating';
      if (operation !== 'loading') refreshExistingOcrScan(this.scope.input, true);
      this.draft = undefined;
      this.confirming = false;
    }
    this.emit();
    return result.error ? undefined : result.script.scriptRevision ?? undefined;
  }
}

export const pageSpeechScriptModel = new PageSpeechScriptModel();
