import { getCachedPageText, OcrSaveConflictError, recognizePageText, savePageText, type PageOcrResult } from '../api/ocr.js';
import type { AiModelProgress } from '../../common/protocol/ai-model/index.js';
import type { PageOcrChange } from '../../common/protocol/ocr/change.js';
import { refreshExistingOcrScan } from './ocrScanModel.js';
import { pageSpeechModel } from './pageSpeech.js';

type PageOcrState =
  | { status: 'checking' }
  | { status: 'unscanned' }
  | { status: 'pending'; slowHint: boolean; modelPhase?: AiModelProgress }
  | { status: 'ready'; result: PageOcrResult }
  | { status: 'editing'; result: PageOcrResult; draft: string; saving: boolean; saveError?: 'failed' | 'conflict' }
  | { status: 'failed'; during: 'lookup' | 'scan'; error: unknown };

type Target = { folder: string; filename: string; page: number; pageCount: number; revision?: string | null };
type Scan = { controller: AbortController; slowHint: boolean; modelPhase?: AiModelProgress; changedRevision?: string };

const SLOW_HINT_MS = 4_000;

class PageOcrModel {
  target: Target | null = null;
  state: PageOcrState = { status: 'checking' };
  autoFollow = false;
  continuingSpeech = false;
  private deferredViewerPage: number | undefined;
  private lookup: AbortController | undefined;
  private changedRevision: string | undefined;
  private readonly scans = new Map<number, Scan>();
  private version = 0;
  private readonly listeners = new Set<() => void>();

  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(state: PageOcrState) {
    if (this.state.status === 'ready' && (state.status !== 'ready' || this.state.result !== state.result)) {
      pageSpeechModel.reset();
    }
    this.state = state;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  open(folder: string, filename: string, page: number, pageCount: number, revision?: string | null) {
    if (this.target?.folder === folder && this.target.filename === filename && this.target.revision === revision) {
      if (this.target.pageCount !== pageCount) {
        this.target.pageCount = pageCount;
        this.publish(this.state);
      }
      if (page === this.target.page) this.refresh();
      else this.move(page - this.target.page);
      return;
    }
    this.close();
    this.target = { folder, filename, page, pageCount, revision };
    this.loadPage(false);
  }

  close = () => {
    if (!this.target) return;
    this.target = null;
    this.autoFollow = false;
    this.continuingSpeech = false;
    this.deferredViewerPage = undefined;
    this.lookup?.abort();
    this.lookup = undefined;
    this.changedRevision = undefined;
    for (const scan of this.scans.values()) scan.controller.abort();
    this.scans.clear();
    this.publish({ status: 'checking' });
  };

  move(offset: number) {
    if (!this.target || !offset || this.state.status === 'editing') return;
    const page = this.target.page + offset;
    if (page < 1 || page > this.target.pageCount) return;
    this.continuingSpeech = false;
    this.showPage(this.target, page);
  }

  toggleAutoFollow(viewerPage: number) {
    const target = this.target;
    if (!target) return;
    this.autoFollow = !this.autoFollow;
    if (!this.autoFollow) {
      this.continuingSpeech = false;
      this.deferredViewerPage = undefined;
    }
    this.publish(this.state);
    if (this.autoFollow) this.followViewerPage(target, viewerPage);
  }

  followViewerPage(book: { folder: string; filename: string }, page: number) {
    const target = this.target;
    if (!this.autoFollow || !target || target.folder !== book.folder || target.filename !== book.filename) return;
    if (page < 1 || page > target.pageCount) return;
    if (this.state.status === 'editing') {
      this.deferredViewerPage = page;
      return;
    }
    if (page === target.page) return;
    const playback = pageSpeechModel.state.status;
    this.continuingSpeech ||= playback === 'playing' || playback === 'preparing';
    this.showPage(target, page);
  }

  stopContinuingSpeech = () => {
    this.continuingSpeech = false;
    this.publish(this.state);
  };

  private showPage(target: Target, page: number) {
    target.page = page;
    this.changedRevision = undefined;
    this.loadPage(false);
  }

  invalidate(change: PageOcrChange) {
    const { target } = this;
    if (!target || target.folder !== change.folder || target.filename !== change.filename) return;
    const page = change.pageIndex + 1;
    const scan = this.scans.get(page);
    if (scan) {
      scan.changedRevision = change.revision;
      return;
    }
    if (target.page !== page || (!this.lookup && this.state.status === 'ready' && this.state.result.revision === change.revision)) return;
    pageSpeechModel.reset();
    this.changedRevision = change.revision;
    this.refresh();
  }

  refresh = () => {
    if (!this.target || this.lookup || this.scans.has(this.target.page)) return;
    if (this.state.status === 'editing') {
      this.changedRevision ??= this.state.result.revision;
      return;
    }
    this.loadPage(true);
  };

  checkPage = () => {
    if (!this.lookup && this.state.status !== 'pending') return this.loadPage(false);
  };

  readAloud = () => {
    const { target, state } = this;
    if (!target || this.changedRevision || state.status !== 'ready' || !state.result.revision || !state.result.text.trim()) return;
    const { folder, filename, page, revision } = target;
    void pageSpeechModel.start({ folder, filename, pageIndex: page - 1, revision: state.result.revision }, revision);
  };

  private completePageLoad(state: Extract<PageOcrState, { status: 'ready' | 'unscanned' | 'failed' }>) {
    if (this.continuingSpeech && state.status === 'unscanned') {
      this.publish(state);
      this.scanPage();
      return;
    }
    const read = this.continuingSpeech && state.status === 'ready';
    this.continuingSpeech = false;
    this.publish(state);
    if (read) this.readAloud();
  }

  private loadPage(background: boolean) {
    if (!this.target || this.state.status === 'editing') return;
    const { folder, filename, page, revision } = this.target;
    this.lookup?.abort();
    this.lookup = undefined;
    const scan = this.scans.get(page);
    if (scan) {
      this.publish({ status: 'pending', slowHint: scan.slowHint, modelPhase: scan.modelPhase });
      return;
    }
    const controller = new AbortController();
    this.lookup = controller;
    const changed = this.changedRevision;
    this.changedRevision = undefined;
    if (!background) this.publish({ status: 'checking' });
    return getCachedPageText(folder, filename, page - 1, controller.signal, revision).then(
      (result) => {
        if (controller.signal.aborted) return;
        this.lookup = undefined;
        if (this.changedRevision && this.changedRevision !== result?.revision) {
          this.refresh();
          return;
        }
        this.changedRevision = undefined;
        const state = this.state;
        if (!this.continuingSpeech && result && state.status === 'ready' && state.result.revision === result.revision
          && state.result.source === result.source && state.result.text === result.text) return;
        if (!result && state.status === 'unscanned') return;
        this.completePageLoad(result ? { status: 'ready', result } : { status: 'unscanned' });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        this.lookup = undefined;
        if (this.changedRevision) {
          this.refresh();
          return;
        }
        if (background && !changed && (this.state.status === 'ready' || this.state.status === 'unscanned')) return;
        this.completePageLoad({ status: 'failed', during: 'lookup', error });
      },
    );
  }

  edit = () => {
    if (this.state.status !== 'ready' || !this.state.result.revision) return;
    // Keep the live draft independent of an in-flight background lookup.
    if (this.lookup) {
      this.lookup.abort();
      this.lookup = undefined;
      this.changedRevision ??= this.state.result.revision;
    }
    const { result } = this.state;
    this.publish({ status: 'editing', result, draft: result.text, saving: false });
  };

  changeDraft = (draft: string) => {
    if (this.state.status !== 'editing' || this.state.saving) return;
    this.publish({ ...this.state, draft });
  };

  cancelEdit = () => {
    if (this.state.status !== 'editing' || this.state.saving) return;
    const { result, saveError } = this.state;
    this.finishEdit(result, saveError === 'conflict');
  };

  save = async () => {
    const { target, state } = this;
    if (!target || state.status !== 'editing' || state.saving || state.saveError === 'conflict' || !state.result.revision) return;
    const saving = { ...state, saving: true, saveError: undefined };
    this.publish(saving);
    try {
      const result = await savePageText(target.folder, target.filename, target.page - 1, state.result.revision, state.draft, target.revision);
      if (this.state === saving) {
        if (this.changedRevision === result.revision) this.changedRevision = undefined;
        this.finishEdit(result);
      }
    } catch (error) {
      if (this.state === saving) this.publish({ ...state, saveError: error instanceof OcrSaveConflictError ? 'conflict' : 'failed' });
    }
  };

  private finishEdit(result: PageOcrResult, conflict = false) {
    const { target, deferredViewerPage: page } = this;
    this.deferredViewerPage = undefined;
    this.publish({ status: 'ready', result });
    if (target && page !== undefined && page !== target.page) this.showPage(target, page);
    else if (conflict) this.checkPage();
    else if (this.changedRevision) this.refresh();
  }

  scanPage = () => {
    if (!this.target || this.state.status === 'checking' || this.state.status === 'pending' || this.state.status === 'editing') return;
    const { folder, filename, page, revision } = this.target;
    this.lookup?.abort();
    this.lookup = undefined;
    const controller = new AbortController();
    const scan: Scan = { controller, slowHint: false, changedRevision: this.changedRevision };
    this.changedRevision = undefined;
    this.scans.set(page, scan);
    this.publish({ status: 'pending', slowHint: false });
    const slow = setTimeout(() => {
      scan.slowHint = true;
      if (this.target?.page === page) this.publish({ status: 'pending', slowHint: true, modelPhase: scan.modelPhase });
    }, SLOW_HINT_MS);
    controller.signal.addEventListener('abort', () => clearTimeout(slow), { once: true });
    const finish = (state: Extract<PageOcrState, { status: 'ready' | 'failed' }>) => {
      clearTimeout(slow);
      if (controller.signal.aborted) return;
      this.scans.delete(page);
      if (this.target?.page !== page) return;
      if (scan.changedRevision && (state.status !== 'ready' || state.result.revision !== scan.changedRevision)) {
        this.changedRevision = scan.changedRevision;
        this.publish(state);
        this.refresh();
      } else this.completePageLoad(state);
    };
    // The server can finish and cache an explicit scan even after the reader closes the dialog.
    void recognizePageText(folder, filename, page - 1, controller.signal, (modelPhase) => {
      if (controller.signal.aborted) return;
      scan.modelPhase = modelPhase;
      if (this.target?.page === page) this.publish({ status: 'pending', slowHint: scan.slowHint, modelPhase });
    }, revision).then(
      (result) => finish({ status: 'ready', result }),
      (error: unknown) => finish({ status: 'failed', during: 'scan', error }),
    );
  };
}

// Each viewer runs in its own browser window.
export const pageOcrModel = new PageOcrModel();

export function handlePageOcrChange(change: PageOcrChange) {
  pageOcrModel.invalidate(change);
  // Document scans reconcile their list alongside the already-polled job progress.
  if (!change.scan) refreshExistingOcrScan(change, true);
}

export function refreshPageOcr(book: { folder: string; filename: string }) {
  const target = pageOcrModel.target;
  if (target?.folder === book.folder && target.filename === book.filename) pageOcrModel.refresh();
  refreshExistingOcrScan(book);
}
