import { deletePageText, getCachedPageText, getOcrConfiguration, loadPageTextLayer, OcrSaveConflictError, recognizePageText, writePageOcr } from '../api/ocr.js';
import { fetchPageSpeechScript } from '../api/pageSpeech.js';
import type { AiModelProgress } from '../../common/protocol/ai-model/index.js';
import type { PdfPageEditChange } from '../../common/protocol/pdf-page-edit/index.js';
import type { PageOcrResult } from '../../common/protocol/ocr/index.js';
import type { PageOcrChange } from '../../common/protocol/ocr/change.js';
import type { PageSpeechRequest } from '../../common/protocol/ocr/speech.js';
import { refreshExistingOcrScan } from './ocrScanModel.js';
import { pageTranslationModel } from './page-translation/index.js';
import { pageSummaryModel } from './pageSummary.js';
import { pageSpeechModel } from './pageSpeech.js';
import { PageOcrPreview } from './pageOcrPreview.js';
import { pageSpeechScriptModel } from './pageSpeechScript.js';

type PageTab = 'ocr' | 'speech' | 'summary' | 'translation';

type PageOcrState =
  | { status: 'checking' }
  | { status: 'unscanned'; configured?: boolean; markError?: boolean }
  | { status: 'marking-blank' }
  | { status: 'pending'; slowHint: boolean; modelPhase?: AiModelProgress }
  | { status: 'ready'; result: PageOcrResult; deletePrompt?: boolean; deleting?: boolean; deleteError?: boolean; markError?: boolean }
  | { status: 'editing'; result: PageOcrResult; draft: string; saving: boolean; saveError?: 'failed' | 'conflict' }
  | { status: 'failed'; during: 'lookup' | 'scan'; error: unknown; markError?: boolean };

type Target = { folder: string; filename: string; page: number; pageCount: number; revision?: string | null };
type Scan = { forSpeech: boolean; controller: AbortController; slowHint: boolean; modelPhase?: AiModelProgress; changedRevision?: string | null };
type NextSpeechPage = { page: number; result: PageOcrResult; input: PageSpeechRequest };
type SpeechLookahead = { controller: AbortController; promise: Promise<NextSpeechPage | undefined>; candidate?: NextSpeechPage };
type SpeechRun = { target: Target; page: number; received: boolean; next?: SpeechLookahead };

const SLOW_HINT_MS = 4_000;

class PageOcrModel {
  target: Target | null = null;
  state: PageOcrState = { status: 'checking' };
  tab: PageTab = 'ocr';
  autoFollow = false;
  continuingSpeech = false;
  private deferredViewerPage: number | undefined;
  readonly preview = new PageOcrPreview();
  private lookup: AbortController | undefined;
  private changedRevision: string | null | undefined;
  private speechRun: SpeechRun | undefined;
  private navigateSpeech: ((page: number) => void) | undefined;
  private readonly scans = new Map<number, Scan>();
  private version = 0;
  private panelVersion = 0;
  private readonly listeners = new Set<() => void>();

  getVersion = () => this.version;
  getPanelVersion = () => this.panelVersion;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(state: PageOcrState, keepSpeech = false) {
    if (!keepSpeech && this.state.status === 'ready' && (state.status !== 'ready' || this.state.result !== state.result)) {
      this.cancelSpeechLookahead();
      pageSpeechModel.reset();
    }
    this.state = state;
    const target = this.target;
    if (target && (state.status === 'editing' || state.status === 'pending' || state.status === 'marking-blank' ||
      (state.status === 'ready' && state.deleting))) this.preview.forget(target, target.page);
    const summary = this.tab === 'summary';
    pageSummaryModel.show(summary && target ? {
      folder: target.folder, filename: target.filename, pageIndex: target.page - 1, fileRevision: target.revision,
    } : undefined);
    const revision = this.tab === 'speech' && state.status === 'ready' && state.result.text.trim() ? state.result.revision : undefined;
    pageSpeechScriptModel.show(target && revision ? {
      folder: target.folder, filename: target.filename, pageIndex: target.page - 1, revision,
    } : undefined, target?.revision);
    this.panelVersion += 1;
    this.notify();
  }

  private notify() {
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
    this.loadPage(false, true);
  }

  updateDocument(book: Pick<Target, 'folder' | 'filename'>, revision?: string | null, change?: PdfPageEditChange) {
    pageTranslationModel.updateDocument(book, revision, change);
    const { target } = this;
    if (!target || target.folder !== book.folder || target.filename !== book.filename || target.revision === revision) return;
    const translation = pageTranslationModel.target;
    if (this.tab !== 'translation' || !translation) return this.close();
    // The translation session already mapped the page through the PDF edit.
    target.revision = revision;
    target.page = translation.page.target.page;
    target.pageCount = translation.session.pageCount;
    this.publish({ status: 'checking' });
  }

  selectTab(tab: PageTab) {
    const { target, state } = this;
    if (!target || tab === this.tab || pageSummaryModel.locked || pageSpeechScriptModel.locked ||
      state.status === 'editing' || state.status === 'marking-blank' || (state.status === 'ready' && state.deletePrompt)) return;
    this.lookup?.abort();
    this.lookup = undefined;
    for (const [page, scan] of this.scans) {
      if (!scan.forSpeech) continue;
      scan.controller.abort();
      this.scans.delete(page);
    }
    this.cancelSpeechLookahead();
    this.navigateSpeech = undefined;
    this.continuingSpeech = false;
    this.changedRevision = undefined;
    pageSpeechModel.reset();
    if (this.tab === 'translation') pageTranslationModel.close();
    this.tab = tab;
    this.loadPage(false);
  }

  close = () => {
    if (!this.target) return;
    if (this.tab === 'translation') pageTranslationModel.close();
    this.target = null;
    this.tab = 'ocr';
    this.cancelSpeechLookahead();
    this.navigateSpeech = undefined;
    pageSpeechModel.reset();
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
    if (!this.target || !offset || pageSpeechScriptModel.locked || pageSummaryModel.locked || this.state.status === 'editing' || this.state.status === 'marking-blank') return;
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
    if ((!this.autoFollow && this.tab !== 'translation') || !target || target.folder !== book.folder || target.filename !== book.filename) return;
    if (page < 1 || page > target.pageCount) return;
    if (pageSpeechScriptModel.locked) return;
    if (pageSummaryModel.locked || this.state.status === 'editing' || this.state.status === 'marking-blank' ||
      (this.state.status === 'ready' && this.state.deleting)) {
      this.deferredViewerPage = page;
      return;
    }
    if (page === target.page) return;
    const playback = pageSpeechModel.state.status;
    this.continuingSpeech ||= this.tab === 'speech' && (playback === 'playing' || playback === 'preparing');
    this.showPage(target, page);
  }

  finishSummaryEdit = async (save: boolean) => {
    if (save) await pageSummaryModel.save();
    else pageSummaryModel.cancel();
    const page = this.deferredViewerPage;
    if (this.tab !== 'summary' || pageSummaryModel.locked || !this.target || page === undefined) return;
    this.deferredViewerPage = undefined;
    if (page !== this.target.page) this.showPage(this.target, page);
  };

  stopContinuingSpeech = () => {
    this.continuingSpeech = false;
    this.publish(this.state);
  };

  stopSpeech = () => {
    this.cancelSpeechLookahead();
    this.continuingSpeech = false;
    pageSpeechModel.stop();
    this.publish(this.state);
  };

  resetSpeech = () => {
    this.cancelSpeechLookahead();
    this.continuingSpeech = false;
    pageSpeechModel.reset();
    this.publish(this.state);
  };

  private cancelSpeechLookahead() {
    this.speechRun?.next?.controller.abort();
    this.speechRun = undefined;
    pageSpeechModel.cancelPrefetch();
  }

  private showPage(target: Target, page: number) {
    target.page = page;
    this.changedRevision = undefined;
    this.loadPage(false, true);
  }

  invalidate(change: PageOcrChange) {
    this.preview.forget(change, change.pageIndex + 1);
    const { target } = this;
    if (!target || target.folder !== change.folder || target.filename !== change.filename) return;
    const page = change.pageIndex + 1;
    if (target.page === page && change.revision === null && this.state.status === 'unscanned' &&
      this.state.configured === undefined) return;
    if (this.tab === 'summary' && Math.abs(target.page - page) <= 1) void pageSummaryModel.refresh();
    const run = this.speechRun;
    const prefetched = run?.next?.candidate;
    if (run && prefetched?.page === page && prefetched.input.revision !== change.revision) {
      run.next?.controller.abort();
      run.next = undefined;
      pageSpeechModel.cancelPrefetch();
      this.prepareNextSpeech(run);
    }
    const scan = this.scans.get(page);
    if (scan) {
      scan.changedRevision = change.revision;
      return;
    }
    if (target.page !== page || (!this.lookup && this.state.status === 'ready' && this.state.result.revision === change.revision)) return;
    this.cancelSpeechLookahead();
    pageSpeechModel.reset();
    this.changedRevision = change.revision;
    this.refresh();
  }

  refresh = () => {
    if (this.tab !== 'ocr' && this.tab !== 'speech') return;
    if (!this.target || this.lookup || this.scans.has(this.target.page) || this.state.status === 'marking-blank') return;
    if (this.state.status === 'editing' || (this.state.status === 'ready' && this.state.deleting)) {
      this.changedRevision ??= this.state.result.revision;
      return;
    }
    this.loadPage(true);
  };

  checkPage = () => {
    if (this.tab === 'translation' && this.target) return pageTranslationModel.refresh(this.target);
    if (this.tab === 'summary') return pageSummaryModel.refresh();
    if (this.tab === 'speech' && this.state.status === 'ready') return pageSpeechScriptModel.refresh();
    if (!this.lookup && this.state.status !== 'pending' && this.state.status !== 'marking-blank') return this.loadPage(false);
  };

  generateSpeechScript = () => {
    if (this.tab !== 'speech' || pageSpeechModel.getAwaitingScript()) return;
    if (pageSpeechModel.state.status === 'failed') this.resetSpeech();
    return pageSpeechScriptModel.generate();
  };

  readAloud = (navigate?: (page: number) => void, lineId?: string) => {
    const { target, state } = this;
    if (this.tab !== 'speech') return;
    if (!target || this.changedRevision !== undefined || pageSpeechScriptModel.locked || state.status !== 'ready' || state.deletePrompt || state.deleting ||
      !state.result.revision || !state.result.text.trim()) return;
    const { folder, filename, page, revision } = target;
    const scriptRevision = pageSpeechScriptModel.value?.scriptRevision;
    if (lineId && (!scriptRevision || !pageSpeechScriptModel.value?.lineIds?.includes(lineId))) return;
    const fromLine = lineId && scriptRevision ? { id: lineId, scriptRevision } : undefined;
    if (fromLine) this.cancelSpeechLookahead();
    pageSpeechScriptModel.clearError();
    this.navigateSpeech = navigate ?? this.navigateSpeech;
    const run = this.speechRun ?? { target, page, received: false };
    this.speechRun = run;
    const input = { folder, filename, pageIndex: page - 1, revision: state.result.revision, fromLine };
    void pageSpeechModel.start(input, revision, {
      onScript: (script) => {
        pageSpeechScriptModel.receive(input, revision, script);
        this.prepareNextSpeech(run);
      },
      onAudioReady: (scriptRevision, id) => pageSpeechScriptModel.markAudioReady(scriptRevision, id),
      onReceived: () => {
        run.received = true;
        this.prepareNextSpeech(run);
        this.prefetchNextAudio(run);
      },
      onEnded: () => {
        if (this.speechRun !== run || !this.navigateSpeech || page >= target.pageCount) {
          this.cancelSpeechLookahead();
          return false;
        }
        void this.advanceSpeech(run);
        return true;
      },
    }, pageSpeechScriptModel.generating);
  };

  private prepareNextSpeech(run: SpeechRun) {
    if (this.speechRun !== run || !this.navigateSpeech || run.next || run.page >= run.target.pageCount) return;
    const { folder, filename, revision, pageCount } = run.target;
    const controller = new AbortController();
    const { signal } = controller;
    const lookahead: SpeechLookahead = { controller, promise: Promise.resolve(undefined) };
    run.next = lookahead;
    lookahead.promise = (async () => {
      for (let page = run.page + 1; page <= pageCount; page++) {
        const pageIndex = page - 1;
        const result = await getCachedPageText(folder, filename, pageIndex, signal, revision) ??
          await recognizePageText(folder, filename, pageIndex, signal, undefined, revision, false, true);
        signal.throwIfAborted();
        if (!result.revision || !result.text.trim()) continue;
        const input = { folder, filename, pageIndex, revision: result.revision };
        lookahead.candidate = { page, result, input };
        const prepared = await fetchPageSpeechScript(input, revision, signal).catch(() => undefined);
        signal.throwIfAborted();
        // An audio request can retry script preparation and report any remaining error on the page.
        if (!prepared || prepared.error || prepared.script.sentences.length) return lookahead.candidate;
        lookahead.candidate = undefined;
      }
    })().catch(() => undefined);
    this.prefetchNextAudio(run);
  }

  private prefetchNextAudio(run: SpeechRun) {
    const lookahead = run.next;
    if (!run.received || !lookahead) return;
    void lookahead.promise.then((next) => {
      if (next && this.speechRun === run && run.next === lookahead) pageSpeechModel.prefetch(next.input, run.target.revision);
    });
  }

  private async advanceSpeech(run: SpeechRun) {
    this.prepareNextSpeech(run);
    while (this.speechRun === run) {
      const lookahead = run.next;
      const next = await lookahead?.promise;
      if (this.speechRun !== run) return;
      if (run.next !== lookahead) continue;
      if (!next || !this.navigateSpeech) { this.stopSpeech(); return; }
      const target = run.target;
      this.lookup?.abort();
      this.lookup = undefined;
      this.changedRevision = undefined;
      this.speechRun = undefined;
      target.page = next.page;
      this.publish({ status: 'ready', result: next.result }, true);
      this.navigateSpeech(next.page);
      this.readAloud();
      return;
    }
  }

  private completePageLoad(state: Extract<PageOcrState, { status: 'ready' | 'unscanned' | 'failed' }>) {
    if (this.continuingSpeech && state.status === 'unscanned' && state.configured) {
      this.publish(state);
      this.scanPage();
      return;
    }
    const read = this.continuingSpeech && state.status === 'ready';
    this.continuingSpeech = false;
    this.publish(state);
    if (read) this.readAloud();
  }

  private loadPage(background: boolean, showPreview = false) {
    if (this.tab !== 'ocr' && this.tab !== 'speech') {
      if (this.tab === 'translation' && this.target) {
        const { folder, filename, page, pageCount, revision } = this.target;
        pageTranslationModel.open({ folder, filename }, page, pageCount, revision);
      }
      this.publish({ status: 'checking' });
      return;
    }
    if (!this.target || this.state.status === 'editing' || this.state.status === 'marking-blank') return;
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
    // Always revalidate, even for a warm page. Explicit refresh and speech never use a preview.
    const preview = showPreview && !this.continuingSpeech && this.preview.read(this.target);
    this.preview.forget(this.target, page);
    if (!background) this.publish(preview ? { status: 'ready', result: preview } : { status: 'checking' });
    let configured: boolean | undefined;
    const lookup = async () => {
      const args = [folder, filename, page - 1, controller.signal, revision] as const;
      const cached = await getCachedPageText(...args);
      if (cached || controller.signal.aborted || this.changedRevision !== undefined) return cached;
      const parsed = await loadPageTextLayer(...args);
      if (!parsed && !controller.signal.aborted && this.changedRevision === undefined) {
        configured = (await getOcrConfiguration(controller.signal)).configured;
      }
      return parsed;
    };
    return lookup().then(
      (result) => {
        if (controller.signal.aborted) return;
        this.lookup = undefined;
        if (this.changedRevision !== undefined && this.changedRevision !== (result?.revision ?? null)) {
          this.refresh();
          return;
        }
        this.changedRevision = undefined;
        this.preview.remember({ folder, filename, page, revision }, result);
        if (result && this.target && page < this.target.pageCount && !this.continuingSpeech && typeof document !== 'undefined' && !document.hidden) {
          this.preview.schedule({ folder, filename, page: page + 1, revision });
        }
        const state = this.state;
        if (!this.continuingSpeech && result && state.status === 'ready' && state.result.revision === result.revision
          && state.result.source === result.source && state.result.text === result.text) return;
        if (!result && state.status === 'unscanned' && state.configured === configured) return;
        this.completePageLoad(result ? { status: 'ready', result } : { status: 'unscanned', configured });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        this.lookup = undefined;
        if (this.changedRevision !== undefined) {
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

  confirmDelete = () => {
    const state = this.state;
    if (state.status !== 'ready' || !state.result.revision || state.deleting) return;
    this.resetSpeech();
    this.publish({ ...state, deletePrompt: true, deleteError: false });
  };

  cancelDelete = () => {
    const state = this.state;
    if (state.status === 'ready' && !state.deleting) this.publish({ ...state, deletePrompt: false });
  };

  delete = async () => {
    const { target, state } = this;
    if (!target || state.status !== 'ready' || !state.deletePrompt || state.deleting || !state.result.revision) return;
    this.lookup?.abort();
    this.lookup = undefined;
    const deleting = { ...state, deleting: true, deleteError: false };
    this.publish(deleting);
    try {
      await deletePageText(target.folder, target.filename, target.page - 1, state.result.revision, target.revision);
      if (this.state === deleting) {
        const page = this.deferredViewerPage;
        this.deferredViewerPage = undefined;
        this.changedRevision = undefined;
        this.publish({ status: 'unscanned' });
        if (page !== undefined && page !== target.page) this.showPage(target, page);
      }
    } catch (error) {
      if (this.state !== deleting) return;
      const page = this.deferredViewerPage;
      this.deferredViewerPage = undefined;
      this.publish({ ...state, deletePrompt: false, deleteError: true });
      if (page !== undefined && page !== target.page) this.showPage(target, page);
      else if (error instanceof OcrSaveConflictError) this.refresh();
    }
  };

  changeDraft = (draft: string) => {
    if (this.state.status !== 'editing' || this.state.saving || this.state.draft === draft) return;
    this.state.draft = draft;
    this.notify();
  };

  cancelEdit = () => {
    if (this.state.status !== 'editing' || this.state.saving) return;
    const { result, saveError } = this.state;
    this.finishEdit(result, saveError === 'conflict');
  };

  markBlank = async () => {
    const { target, state } = this;
    if (!target) return;
    if (state.status === 'editing') return this.save(true);
    if (state.status !== 'unscanned' && !(state.status === 'failed' && state.during === 'scan') &&
      !(state.status === 'ready' && state.result.source === 'none')) return;
    this.lookup?.abort();
    this.lookup = undefined;
    const saving = { status: 'marking-blank' } as const;
    this.publish(saving);
    try {
      const result = await writePageOcr({
        folder: target.folder, filename: target.filename, pageIndex: target.page - 1, revision: null, source: 'blank',
      }, target.revision);
      if (this.state === saving) this.finishWrite(result);
    } catch (error) {
      if (this.state !== saving) return;
      const page = this.deferredViewerPage;
      this.deferredViewerPage = undefined;
      this.publish({ ...state, markError: true });
      if (page !== undefined && page !== target.page) this.showPage(target, page);
      else if (error instanceof OcrSaveConflictError || this.changedRevision !== undefined) this.refresh();
    }
  };

  save = async (blank = false) => {
    const { target, state } = this;
    if (!target || state.status !== 'editing' || state.saving || state.saveError === 'conflict' || !state.result.revision) return;
    const saving = { ...state, saving: true, saveError: undefined };
    this.publish(saving);
    try {
      const page = { folder: target.folder, filename: target.filename, pageIndex: target.page - 1, revision: state.result.revision };
      const result = await writePageOcr(blank ? { ...page, source: 'blank' } : { ...page, text: state.draft }, target.revision);
      if (this.state === saving) this.finishWrite(result);
    } catch (error) {
      if (this.state === saving) this.publish({ ...state, saveError: error instanceof OcrSaveConflictError ? 'conflict' : 'failed' });
    }
  };

  private finishWrite(result: PageOcrResult) {
    if (this.changedRevision === result.revision) this.changedRevision = undefined;
    this.finishEdit(result);
  }

  private finishEdit(result: PageOcrResult, conflict = false) {
    const { target, deferredViewerPage: page } = this;
    this.deferredViewerPage = undefined;
    this.publish({ status: 'ready', result });
    if (target && page !== undefined && page !== target.page) this.showPage(target, page);
    else if (conflict) this.checkPage();
    else if (this.changedRevision) this.refresh();
  }

  scanPage = () => {
    if (this.tab !== 'ocr' && this.tab !== 'speech') return;
    if (!this.target || this.state.status === 'checking' || this.state.status === 'pending' || this.state.status === 'editing' || this.state.status === 'marking-blank') return;
    const { folder, filename, page, revision } = this.target;
    this.lookup?.abort();
    this.lookup = undefined;
    const controller = new AbortController();
    const scan: Scan = { forSpeech: this.continuingSpeech, controller, slowHint: false, changedRevision: this.changedRevision };
    this.changedRevision = undefined;
    this.scans.set(page, scan);
    this.publish({ status: 'pending', slowHint: false });
    const showingScan = () => (this.tab === 'ocr' || this.tab === 'speech') && this.target?.page === page;
    const slow = setTimeout(() => {
      scan.slowHint = true;
      if (showingScan()) this.publish({ status: 'pending', slowHint: true, modelPhase: scan.modelPhase });
    }, SLOW_HINT_MS);
    controller.signal.addEventListener('abort', () => clearTimeout(slow), { once: true });
    const finish = (state: Extract<PageOcrState, { status: 'ready' | 'failed' }>) => {
      clearTimeout(slow);
      if (controller.signal.aborted) return;
      this.scans.delete(page);
      if (this.tab === 'summary' && this.target && Math.abs(this.target.page - page) <= 1) void pageSummaryModel.refresh();
      if (!showingScan()) return;
      if (scan.changedRevision !== undefined && (state.status !== 'ready' || state.result.revision !== scan.changedRevision)) {
        this.changedRevision = scan.changedRevision;
        this.publish(state);
        this.refresh();
      } else this.completePageLoad(state);
    };
    // The server can finish and cache an explicit scan even after the reader closes the dialog.
    void recognizePageText(folder, filename, page - 1, controller.signal, (modelPhase) => {
      if (controller.signal.aborted) return;
      scan.modelPhase = modelPhase;
      if (showingScan()) this.publish({ status: 'pending', slowHint: scan.slowHint, modelPhase });
    }, revision, false, scan.forSpeech).then(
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
  if (!change.scan) refreshExistingOcrScan({ folder: change.folder, filename: change.filename }, true);
}

export function refreshPageOcr(book: { folder: string; filename: string }) {
  pageOcrModel.preview.forget(book);
  const target = pageOcrModel.target;
  if (target?.folder === book.folder && target.filename === book.filename) pageOcrModel.refresh();
  refreshExistingOcrScan(book);
}
