export interface OpeningPageImage {
  page: number;
  pageCount: number;
  imageUrl: string;
  widthPoints: number;
  heightPoints: number;
}

type PreviewResponse = OpeningPageImage | { retryAfterMs: number } | undefined;

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms === 0) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export class ViewerOpeningModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private request?: AbortController;
  private nextPage = 1;
  private painted?: readonly number[];
  private originalOnly = false;
  private companion?: number;
  private readonly images = new Map<number, OpeningPageImage>();
  private neighborsStarted = false;
  private onConflict?: (code?: string) => void;
  readonly prefetchedPages: number[] = [];
  image?: OpeningPageImage;
  shownPage?: number;
  status: 'opening' | 'preview' | 'ready' | 'error' = 'opening';

  constructor(readonly url: string, readonly revision: string) {}

  get page() { return this.nextPage; }
  get useOriginal() { return this.originalOnly; }
  get paintedPages() { return this.painted; }
  isPainted(index: number) { return this.painted?.includes(index) ?? true; }

  // A manifest exposes the entire layout before the first texture arrives.
  showChunks() {
    this.painted = [];
    this.complete();
  }

  presented(indices: readonly number[]) {
    const previous = this.painted;
    if (!previous || this.locked || (previous.length === indices.length &&
      indices.every((index, i) => index === previous[i]))) return;
    this.painted = indices;
    this.emit();
  }

  // A missing chunk can switch this revision back to the original exactly once.
  fallback(page: number) {
    if (this.originalOnly) return;
    this.originalOnly = true;
    this.nextPage = page;
    this.status = 'opening';
    this.emit();
  }
  get locked() { return this.status !== 'ready'; }
  getImage(page: number) { return this.images.get(page); }
  prioritizeCompanion(page?: number) { this.companion = page; }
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
    this.image = this.images.get(target) ?? this.image;
    this.emit();
  }

  start(page: number, onConflict: (code?: string) => void): Promise<void> {
    this.cancel();
    this.painted = undefined;
    const request = new AbortController();
    this.request = request;
    this.status = 'opening';
    this.shownPage = undefined;
    this.neighborsStarted = false;
    this.companion = undefined;
    this.onConflict = onConflict;
    this.prefetchedPages.length = 0;
    this.nextPage = page;
    this.emit();
    return this.loadFirst(page, request.signal);
  }

  private async loadFirst(page: number, signal: AbortSignal) {
    let image = await this.fetchPage(page, signal);
    if (image && 'retryAfterMs' in image) {
      // Only the preview waits for this retry.
      await waitForRetry(image.retryAfterMs, signal);
      if (signal.aborted) return;
      page = this.nextPage;
      image = await this.fetchPage(page, signal);
    }
    if (!image || 'retryAfterMs' in image) return;
    if (signal.aborted || this.status !== 'opening') { URL.revokeObjectURL(image.imageUrl); return; }
    this.images.set(image.page, image);
    this.image = image;
    if (this.nextPage === page) this.nextPage = image.page;
    this.status = 'preview';
    this.emit();
  }

  private async fetchPage(page: number, signal: AbortSignal): Promise<PreviewResponse> {
    let imageUrl: string | undefined;
    try {
      const response = await fetch(this.url.split('?')[0] + '/preview', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page, revision: this.revision }),
      });
      if (response.status === 409 && !signal.aborted) {
        const reason = await response.json().catch(() => undefined);
        if (signal.aborted) return;
        this.cancel();
        this.status = 'opening';
        this.emit();
        this.onConflict?.(reason?.code ?? reason?.error);
        return;
      }
      const retryAfter = response.headers.get('Retry-After');
      if (response.status === 503 && retryAfter && /^\d+$/.test(retryAfter)) {
        return { retryAfterMs: Math.min(15, Number(retryAfter)) * 1000 };
      }
      if (!response.ok || response.headers.get('X-Pdfit-Preview-Revision') !== this.revision) return;
      const number = (key: string) => Number(response.headers.get('X-Pdfit-Preview-' + key));
      const shown = number('Page');
      const pageCount = number('Page-Count');
      const widthPoints = number('Width-Points');
      const heightPoints = number('Height-Points');
      if (![shown, pageCount].every(value => Number.isSafeInteger(value) && value > 0) || shown > pageCount ||
          ![widthPoints, heightPoints].every(value => Number.isFinite(value) && value > 0)) return;
      const blob = await response.blob();
      if (blob.type !== 'image/jpeg' || blob.size > 1024 * 1024 || signal.aborted) return;
      imageUrl = URL.createObjectURL(blob);
      const image = new Image();
      image.src = imageUrl;
      await image.decode();
      if (signal.aborted) return;
      const result = { page: shown, pageCount, imageUrl, widthPoints, heightPoints };
      imageUrl = undefined;
      return result;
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
    if (this.neighborsStarted || this.status !== 'preview' || !this.request) return;
    this.neighborsStarted = true;
    void this.prefetch(page, this.image.pageCount, this.request.signal);
  }

  private async prefetch(anchor: number, pageCount: number, signal: AbortSignal) {
    const pages = [anchor + 1, anchor - 1, anchor + 2, anchor - 2]
      .filter(page => page >= 1 && page <= pageCount);
    let retried = false;
    while (pages.length > 0 && !signal.aborted) {
      const target = pages.indexOf(this.nextPage);
      const companion = this.companion == null ? -1 : pages.indexOf(this.companion);
      const [page] = pages.splice(target >= 0 ? target : Math.max(companion, 0), 1);
      const image = await this.fetchPage(page, signal);
      if (!image) continue;
      if ('retryAfterMs' in image) {
        if (retried) return;
        retried = true;
        pages.unshift(page);
        await waitForRetry(image.retryAfterMs, signal);
        continue;
      }
      if (signal.aborted || image.page !== page || image.pageCount !== pageCount) {
        URL.revokeObjectURL(image.imageUrl);
        continue;
      }
      this.images.set(page, image);
      this.prefetchedPages.push(page);
      if (this.nextPage === page) this.image = image;
      this.emit();
    }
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
    for (const image of this.images.values()) URL.revokeObjectURL(image.imageUrl);
    this.images.clear();
    this.image = undefined;
  }
}
