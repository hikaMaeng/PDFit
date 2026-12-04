import type { PageSpeechError, PageSpeechRequest, PageSpeechScript, StoredPageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { fetchPageSpeechScript, managePageSpeechScript } from '../api/pageSpeech.js';

type Scope = { input: PageSpeechRequest; fileRevision?: string | null; key: string };
type Operation = 'loading' | 'generating' | 'saving' | 'deleting';

const keyFor = ({ folder, filename, pageIndex, revision }: PageSpeechRequest, fileRevision?: string | null) =>
  JSON.stringify([folder, filename, pageIndex, revision, fileRevision]);

class PageSpeechScriptModel {
  value?: StoredPageSpeechScript;
  cached = true;
  draft?: string;
  confirming = false;
  pending?: Operation;
  error?: PageSpeechError;
  private scope?: Scope;
  private request?: AbortController;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  get locked() { return this.draft !== undefined || this.confirming || this.pending === 'saving' || this.pending === 'deleting'; }
  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit() {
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
  }

  load = () => {
    if (this.value) return;
    return this.run('loading', ({ input, fileRevision }, signal) =>
      managePageSpeechScript(input, fileRevision, 'status', signal));
  };

  receive(input: PageSpeechRequest, fileRevision: string | null | undefined, script: PageSpeechScript) {
    if (keyFor(input, fileRevision) !== this.scope?.key || this.locked) return;
    this.request?.abort();
    this.request = undefined;
    this.pending = this.error = undefined;
    this.value = script;
    this.cached = script.cached;
    this.emit();
  }

  beginEdit = () => {
    if (this.pending || !this.value?.sentences) return;
    this.error = undefined;
    this.draft = this.value.sentences.join('\n');
    this.emit();
  };

  changeDraft = (value: string) => {
    if (this.pending || this.draft === undefined) return;
    this.draft = value;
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

  generate = () => this.run('generating', ({ input, fileRevision }, signal) => fetchPageSpeechScript(input, fileRevision, signal));

  save = () => {
    const text = this.draft;
    const scriptRevision = this.value?.scriptRevision;
    if (!text?.trim() || !scriptRevision) return;
    return this.run('saving', ({ input, fileRevision }, signal) =>
      managePageSpeechScript({ ...input, scriptRevision, text }, fileRevision, 'edit', signal));
  };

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
      this.draft = undefined;
      this.confirming = false;
    }
    this.emit();
  }
}

export const pageSpeechScriptModel = new PageSpeechScriptModel();
