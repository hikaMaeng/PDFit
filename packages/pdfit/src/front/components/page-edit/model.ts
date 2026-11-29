import { isPdfPageInsertion, PDF_PAGE_IMAGE_MAX_BYTES, PDF_PAGE_IMAGE_TYPES, type PdfPageEditErrorCode, type PdfPageEditOperation, type PdfPageEditVersion } from '../../../common/protocol/pdf-page-edit/index.js';

type Edit = { page: number; pageCount: number; operation: PdfPageEditOperation; image?: File };
type EditFailure = PdfPageEditErrorCode | 'failed' | 'clipboard';

export class PageEditModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly endpoint: string;
  private revision: string | null | undefined;
  draft: Edit | null = null;
  saving = false;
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
  getDocumentRevision = () => this.revision;

  accept(previous: string | undefined, revision: string, onChange?: () => void) {
    if (this.saving || this.revision !== previous || this.revision === revision) return;
    this.revision = revision;
    this.draft = null;
    onChange?.();
    this.emit();
  }

  private emit() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  async load(signal: AbortSignal) {
    let revision: string | null = null;
    try {
      const request = await fetch(this.endpoint, { signal });
      if (request.ok) {
        const result = await request.json() as PdfPageEditVersion;
        if (typeof result.revision === 'string' && result.revision) revision = result.revision;
      }
    } catch {
      // Let the viewer try its original URL when the edit endpoint is unavailable.
    }
    if (!signal.aborted) {
      this.revision = revision;
      this.emit();
    }
  }

  open(page: number, pageCount: number, operation: PdfPageEditOperation) {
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

  async save(edit: Edit | null, onSaved: (page: number) => void) {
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
    this.saving = true;
    this.error = null;
    this.saved = false;
    this.emit();
    try {
      const response = await fetch(this.endpoint, { method: 'PATCH', body: form });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { code?: PdfPageEditErrorCode };
        this.error = response.status === 409 ? 'conflict' : result.code ?? 'failed';
        return;
      }
      const { revision } = await response.json() as PdfPageEditVersion;
      if (typeof revision !== 'string' || !revision) throw new Error('The saved PDF revision is missing.');
      this.revision = revision;
      this.saved = true;
      this.draft = null;
      onSaved(operation === 'insert-after' ? page + 1 : operation === 'delete' ? Math.min(page, pageCount - 1) : page);
      window.dispatchEvent(new Event('folders-changed'));
    } catch {
      this.error = 'failed';
    } finally {
      this.saving = false;
      this.emit();
    }
  }
}
