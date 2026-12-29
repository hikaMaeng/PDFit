import {
  isPdfPageInsertion, PDF_PAGE_EDIT_STREAM, PDF_PAGE_EDIT_STAGES, PDF_PAGE_IMAGE_MAX_BYTES, PDF_PAGE_IMAGE_TYPES,
  type PdfPageEditChange, type PdfPageEditErrorCode, type PdfPageEditOperation, type PdfPageEditProgress,
  type PdfPageEditStage, type PdfPageEditVersion,
} from '../../../common/protocol/pdf-page-edit/index.js';

type Edit = { page: number; pageCount: number; operation: PdfPageEditOperation; image?: File };
type EditFailure = PdfPageEditErrorCode | 'failed' | 'clipboard';
type RevisionChange = { previous: string; revision: string; onChange?: () => void };
export type OnPageEditSaved = (page: number, revision: string, change: PdfPageEditChange) => void;

type SaveResult = PdfPageEditVersion | { code: PdfPageEditErrorCode | 'failed' };

async function readSaveResult(response: Response, progress: PdfPageEditProgress): Promise<SaveResult> {
  if (!response.headers.get('Content-Type')?.startsWith(PDF_PAGE_EDIT_STREAM)) return response.json();
  if (!response.body) throw new Error('Empty PDF edit response.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Incomplete PDF edit response.');
      const lines = (pending + value).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as SaveResult | { stage: PdfPageEditStage };
        if ('revision' in event || 'code' in event) return event;
        if (PDF_PAGE_EDIT_STAGES.includes(event.stage)) progress(event.stage);
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export class PageEditModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly endpoint: string;
  private revision: string | null | undefined;
  private alias?: string;
  private waitingChanges: RevisionChange[] = [];
  private reading: Promise<void> | null = null;
  private refreshAgain = false;
  draft: Edit | null = null;
  progress: { page: number; operation: PdfPageEditOperation; started: number; stage: 'sending' | PdfPageEditStage } | null = null;
  get saving() { return this.progress !== null; }
  saved = false;
  error: EditFailure | null = null;

  constructor(url: string) {
    this.endpoint = `${url}/page-edit`;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = () => this.version;
  getSaving = () => this.saving;

  getDocumentRevision = () => this.revision;
  getDocumentAlias = () => this.alias;

  accept(previous: string, revision: string, onChange?: () => void) {
    if (this.saving || this.revision === undefined) {
      this.waitingChanges.push({ previous, revision, onChange });
      return;
    }
    if (this.revision === revision || this.alias === revision) return;
    if (this.revision !== previous && this.alias !== previous) {
      void this.refresh(undefined, true);
      return;
    }
    this.revision = revision;
    this.alias = undefined;
    this.draft = null;
    onChange?.();
    this.emit();
  }

  private emit() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  private async readRevision(signal?: AbortSignal): Promise<PdfPageEditVersion | undefined> {
    try {
      const request = await fetch(this.endpoint, { signal, cache: 'no-store' });
      if (request.ok) {
        const result = await request.json() as PdfPageEditVersion;
        if (typeof result.revision === 'string' && result.revision) return result;
      }
    } catch {
      // Let the viewer try its original URL when the edit endpoint is unavailable.
    }
  }

  async load(signal: AbortSignal) {
    const previous = this.revision;
    const revision = await this.readRevision(signal);
    if (signal.aborted || this.saving || this.revision !== previous) return;
    this.revision = revision?.revision ?? null;
    this.alias = revision?.alias;
    this.emit();
    this.applyWaitingChanges();
  }

  refresh(signal?: AbortSignal, afterCurrent = false) {
    if (this.reading) {
      this.refreshAgain ||= afterCurrent;
      return this.reading;
    }
    if (this.saving || this.revision === undefined) return;
    const previous = this.revision;
    const read = this.readRevision(signal).then((result) => {
      if (signal?.aborted || this.saving || this.revision !== previous || !result || result.revision === previous) return;
      // Publishing an edited PDF changes its file revision, not the page order.
      if (previous !== result.alias) this.draft = null;
      this.revision = result.revision;
      this.alias = result.alias;
      this.emit();
    }).finally(() => {
      this.reading = null;
      if (this.refreshAgain) {
        this.refreshAgain = false;
        void this.refresh();
      }
    });
    this.reading = read;
    return read;
  }

  private applyWaitingChanges() {
    for (const { previous, revision, onChange } of this.waitingChanges.splice(0)) this.accept(previous, revision, onChange);
  }

  open(page: number, pageCount: number, operation: PdfPageEditOperation) {
    if (this.saving) return;
    this.draft = { page, pageCount, operation };
    this.clearNotice();
  }

  close() {
    if (this.saving) return;
    this.draft = null;
    this.clearNotice();
  }

  clearNotice = () => {
    this.saved = false;
    this.error = null;
    this.emit();
  };

  setInsertion(operation: 'insert-before' | 'insert-after') {
    if (!this.draft || this.saving) return;
    this.draft.operation = operation;
    this.emit();
  }

  setImage(image?: File) {
    if (!this.draft || this.saving) return;
    this.error = !image || PDF_PAGE_IMAGE_TYPES.some((type) => image.type === type) || !image.type ? null : 'image';
    this.draft.image = this.error ? undefined : image;
    this.emit();
  }

  async readClipboard() {
    const draft = this.draft;
    if (!draft || this.saving) return;
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = PDF_PAGE_IMAGE_TYPES.find((candidate) => item.types.includes(candidate));
        if (!type) continue;
        const blob = await item.getType(type);
        if (this.draft === draft) this.setImage(new File([blob], `clipboard.${type.split('/')[1]}`, { type }));
        return;
      }
    } catch {
      // The native paste gesture also works without clipboard-read permission.
    }
    if (this.draft === draft && !this.saving) {
      this.error = 'clipboard';
      this.emit();
    }
  }

  async save(edit: Edit | null, onSaved: OnPageEditSaved) {
    if (!edit || !this.revision || this.saving) return;
    const { page, pageCount, operation, image } = edit;
    if (page < 1 || page > pageCount || (operation === 'replace' && !image)) return;
    if (image && image.size > PDF_PAGE_IMAGE_MAX_BYTES) {
      this.error = 'too-large';
      this.emit();
      return;
    }
    const form = new FormData();
    form.set('revision', this.revision);
    form.set('page', String(page));
    form.set('operation', operation);
    if (image && (operation === 'replace' || isPdfPageInsertion(operation))) form.set('image', image);
    const progress: NonNullable<PageEditModel['progress']> = { page, operation, started: performance.now(), stage: 'sending' };
    this.progress = progress;
    this.error = null;
    this.saved = false;
    this.emit();
    try {
      const response = await fetch(this.endpoint, { method: 'PATCH', body: form, headers: { Accept: PDF_PAGE_EDIT_STREAM } });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { code?: PdfPageEditErrorCode };
        this.error = response.status === 409 ? 'conflict' : result.code ?? 'failed';
        return;
      }
      const result = await readSaveResult(response, (stage) => {
        progress.stage = stage;
        this.emit();
      });
      if ('code' in result) {
        this.error = result.code || 'failed';
        return;
      }
      const { revision } = result;
      if (typeof revision !== 'string' || !revision) throw new Error('The saved PDF revision is missing.');
      this.revision = revision;
      this.alias = result.alias;
      this.saved = true;
      this.draft = null;
      const count = pageCount + Number(isPdfPageInsertion(operation)) - Number(operation === 'delete');
      onSaved(operation === 'insert-after' ? page + 1 : Math.min(page, count), revision, { operation, page, pageCount: count });
      window.dispatchEvent(new Event('folders-changed'));
    } catch {
      this.error = 'failed';
    } finally {
      this.progress = null;
      this.emit();
      this.applyWaitingChanges();
      if (this.error) void this.refresh(undefined, true);
    }
  }
}
