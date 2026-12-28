import { pageOcrModel } from '../model/pageOcr.js';
import { pageSpeechModel } from '../model/pageSpeech.js';
import { pageSummaryModel } from '../model/pageSummary.js';
import { pageSpeechScriptModel } from '../model/pageSpeechScript.js';
import { pageTranslationModel } from '../model/page-translation/index.js';

type Book = { folder: string; filename: string; revision?: string | null };

function ocrState() {
  return { open: Boolean(pageOcrModel.target), page: pageOcrModel.target?.page, tab: pageOcrModel.tab,
    status: pageOcrModel.state.status, autoFollow: pageOcrModel.autoFollow, continuingSpeech: pageOcrModel.continuingSpeech,
    summaryPending: pageSummaryModel.pending, summaryError: pageSummaryModel.error };
}

function speechState() {
  return { ...ocrState(), playback: pageSpeechModel.state.status, volume: pageSpeechModel.getVolume(), rate: pageSpeechModel.getRate() };
}

function ensureOcr(book: Book) {
  const target = pageOcrModel.target;
  return target && target.folder === book.folder && target.filename === book.filename && target.revision === book.revision;
}

function ocrBusy() {
  const state = pageOcrModel.state;
  return state.status === 'marking-blank' || state.status === 'editing' && state.saving || state.status === 'ready' && state.deleting || pageSummaryModel.pending === 'saving';
}

export async function runAssistantPagePanel(book: Book, panel: string, operation: string) {
  if (panel === 'ocr' || panel === 'summary') {
    if (!ensureOcr(book)) { if (operation === 'refresh') throw new Error('The OCR panel is not open.'); return { open: false }; }
    if (operation === 'close') { if (ocrBusy()) throw new Error('The page content is being saved.'); pageOcrModel.close(); }
    else if (operation === 'refresh') { if (ocrBusy() || pageSummaryModel.locked || pageSpeechScriptModel.locked) throw new Error('The page content is being edited.'); pageOcrModel.checkPage(); }
    return ocrState();
  }
  if (panel === 'translation') {
    const target = pageTranslationModel.target;
    if (!target || !target.session.matches(book)) { if (operation === 'refresh') throw new Error('The translation panel is not open.'); return { open: false }; }
    if (operation === 'close') pageOcrModel.close();
    if (operation === 'refresh') pageTranslationModel.refresh(book);
    return { open: Boolean(pageTranslationModel.target), page: target.page.target.page, refreshing: target.page.getRefreshing(), resultSaving: target.page.resultSaving };
  }
}

async function waitForSpeechSource(book: Book) {
  const ready = () => !ensureOcr(book) || (pageOcrModel.tab === 'summary' ? !pageSummaryModel.pending : pageOcrModel.state.status !== 'checking');
  if (ready()) return;
  await new Promise<void>((resolve) => {
    const finish = () => { window.clearTimeout(timer); unsubscribe(); unsubscribeSummary(); resolve(); };
    const check = () => { if (ready()) finish(); };
    const unsubscribe = pageOcrModel.subscribe(check);
    const unsubscribeSummary = pageSummaryModel.subscribe(check);
    const timer = window.setTimeout(finish, 12_000);
    check();
  });
}

export async function runAssistantPageAction(book: Book, action: string, args: Record<string, unknown>, page: number, pageCount: number, navigate: (page: number) => void) {
  const operation = args.operation;
  if (action === 'viewer.ocr_control') {
    if (operation === 'state') return ensureOcr(book) ? ocrState() : { open: false };
    if (operation === 'close') return runAssistantPagePanel(book, 'ocr', 'close');
    if (!ensureOcr(book)) pageOcrModel.open(book.folder, book.filename, page, pageCount, book.revision);
    if (operation === 'follow' && typeof args.enabled === 'boolean') {
      if (pageOcrModel.autoFollow !== args.enabled) pageOcrModel.toggleAutoFollow(page);
      if (pageOcrModel.autoFollow !== args.enabled) throw new Error('OCR page following was not changed.');
    } else if (operation === 'tab' && (args.tab === 'ocr' || args.tab === 'summary')) {
      pageOcrModel.selectTab(args.tab);
      if (pageOcrModel.tab !== args.tab) throw new Error('The requested tab is unavailable while the current page is being edited.');
    } else if (operation === 'move' && typeof args.offset === 'number' && Number.isInteger(args.offset)) {
      const expected = (pageOcrModel.target?.page ?? page) + args.offset;
      pageOcrModel.move(args.offset);
      if (pageOcrModel.target?.page !== expected) throw new Error('The OCR panel did not move to the requested page.');
    }
    else if (operation === 'refresh') return runAssistantPagePanel(book, 'ocr', 'refresh');
    else throw new Error('Invalid page OCR control.');
    return ocrState();
  }
  if (action === 'viewer.speech_control') {
    if (operation === 'state') return speechState();
    if (operation === 'volume' && typeof args.volume === 'number') pageSpeechModel.setVolume(args.volume);
    else if (operation === 'rate' && (args.step === 1 || args.step === -1)) pageSpeechModel.changeRate(args.step);
    else if (operation === 'pause') { if (!ensureOcr(book)) throw new Error('The document is not being read aloud.'); pageSpeechModel.pause(); }
    else if (operation === 'stop') { if (!ensureOcr(book)) throw new Error('The document is not being read aloud.'); pageOcrModel.stopSpeech(); }
    else if (operation === 'play' || operation === 'seek') {
      if (!ensureOcr(book)) pageOcrModel.open(book.folder, book.filename, page, pageCount, book.revision);
      if (pageOcrModel.tab === 'translation') throw new Error('Select OCR or summary for speech.');
      await waitForSpeechSource(book);
      if (!ensureOcr(book)) throw new Error('The reader changed while loading speech.');
      if (pageOcrModel.tab === 'summary' && !pageSummaryModel.playable || pageOcrModel.tab === 'ocr' && pageOcrModel.state.status !== 'ready') throw new Error('The selected page is not ready for speech.');
      const lineId = typeof args.lineId === 'string' ? args.lineId : undefined;
      if (operation === 'seek' && !lineId) throw new Error('A saved script line ID is required.');
      if (lineId) {
        const lineIds = pageOcrModel.tab === 'summary' ? pageSummaryModel.value?.lineIds : pageSpeechScriptModel.value?.lineIds;
        if (!lineIds?.includes(lineId)) throw new Error('The specified reading line was not found.');
      }
      pageOcrModel.readAloud(navigate, lineId);
    } else throw new Error('Invalid speech control.');
    return speechState();
  }
  throw new Error('The reader does not support the requested page action.');
}
