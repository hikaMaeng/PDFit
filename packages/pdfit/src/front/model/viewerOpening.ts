export interface OpeningPageImage {
  page: number;
  pageCount: number;
  imageUrl: string;
  width: number;
  height: number;
}

export class ViewerOpeningModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private request?: AbortController;
  private nextPage = 1;
  image?: OpeningPageImage;
  shownPage?: number;
  status: 'opening' | 'preview' | 'ready' | 'error' = 'opening';

  constructor(readonly url: string, readonly revision: string) {}

  get page() { return this.nextPage; }
  get locked() { return this.status !== 'ready'; }
  getSnapshot = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit() {
    this.version++;
    this.listeners.forEach(listener => listener());
  }

  navigate(page: number) {
    if (!Number.isSafeInteger(page) || page < 1) return;
    const target = this.image ? Math.min(page, this.image.pageCount) : page;
    if (target === this.nextPage) return;
    this.nextPage = target;
    this.emit();
  }

  start(page: number, onConflict: () => void): Promise<void> {
    this.cancel();
    const request = new AbortController();
    this.request = request;
    this.status = 'opening';
    this.shownPage = undefined;
    this.nextPage = page;
    this.emit();
    const image = this.load(page, request.signal, onConflict);
    return new Promise(resolve => {
      const timer = setTimeout(resolve, 350);
      void image.finally(() => { clearTimeout(timer); resolve(); });
    });
  }

  private async load(page: number, signal: AbortSignal, onConflict: () => void) {
    let imageUrl: string | undefined;
    try {
      const response = await fetch(this.url.split('?')[0] + '/preview', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page, revision: this.revision }),
      });
      if (response.status === 409 && !signal.aborted) onConflict();
      if (!response.ok || response.headers.get('X-Pdfit-Preview-Revision') !== this.revision) return;
      const number = (key: string) => Number(response.headers.get('X-Pdfit-Preview-' + key));
      const shown = number('Page');
      const pageCount = number('Page-Count');
      const width = number('Width');
      const height = number('Height');
      if (![shown, pageCount, width, height].every(value => Number.isSafeInteger(value) && value > 0) || shown > pageCount) return;
      const blob = await response.blob();
      if (blob.type !== 'image/jpeg' || blob.size > 1024 * 1024 || signal.aborted) return;
      imageUrl = URL.createObjectURL(blob);
      const image = new Image();
      image.src = imageUrl;
      await image.decode();
      if (signal.aborted || this.status !== 'opening') return;
      this.image = { page: shown, pageCount, imageUrl, width, height };
      imageUrl = undefined;
      if (this.nextPage === page) this.nextPage = shown;
      this.status = 'preview';
      this.emit();
    } catch {
      // The full viewer continues when a preview is unavailable.
    } finally {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    }
  }

  markImagePainted(page: number) {
    if (this.image?.page !== page || this.shownPage === page) return;
    this.shownPage = page;
    this.emit();
  }

  complete() {
    this.cancel();
    this.status = 'ready';
    this.emit();
  }

  fail() {
    this.request?.abort();
    this.status = 'error';
    this.emit();
  }

  cancel() {
    this.request?.abort();
    this.request = undefined;
    if (this.image) URL.revokeObjectURL(this.image.imageUrl);
    this.image = undefined;
  }
}
