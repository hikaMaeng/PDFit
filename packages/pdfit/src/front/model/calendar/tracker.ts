import type { PdfGpuViewerController } from '@pdfgpu/core';
import { CALENDAR, calendarRoutes, type ReadingBook } from '../../../common/protocol/calendar/index.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { VIEWER_REOPENED } from '../../viewer/openViewer.js';
import { spreadRowPages } from '../../viewer/spreadPairing.js';
import { pageSpeechModel } from '../pageSpeech.js';
import type { ViewerOpeningModel } from '../viewerOpening.js';
import { changedCalendar } from './changes.js';
import { ReadingClock } from './clock.js';

export function createReadingClock(book: ReadingBook) {
  return new ReadingClock(book, createBrowserUuid, report => {
    const body = JSON.stringify(report);
    void fetch(CALENDAR + calendarRoutes.report.path, {
      method: calendarRoutes.report.method, headers: { 'Content-Type': 'application/json' },
      body, keepalive: body.length < 50000,
    }).then(response => { if (response.ok) changedCalendar(report.date); }).catch(() => { /* The next cumulative report includes this interval. */ });
  });
}

// A preview and the PDFGPU controller belong to the same visit.
export function trackReading(clock: ReadingClock, controller: PdfGpuViewerController | null, opening?: ViewerOpeningModel) {
  const book = clock.book;
  let away = false;
  let blurred = !document.hasFocus();
  const sample = (reopened: boolean) => {
    const state = controller?.getState();
    let total = state?.pageCount ?? 0;
    let pages: number[] = [];
    if (opening?.locked) {
      total = opening.image?.pageCount ?? 0;
      const page = opening.shownPage;
      if (page && total) pages = state?.viewMode === 'spread'
        ? spreadRowPages(page, total, state.spreadPairing).filter(n => opening.getImage(n)) : [page];
    } else if (state?.loadPhase === 'ready' && !state.error) {
      pages = state.visiblePages.filter(index => !opening || opening.isPainted(index)).map(index => index + 1);
    }
    const spoken = !away && !book.source ? pageSpeechModel.playingPage(book.folder, book.filename) : undefined;
    clock.sample(Date.now(), total, away ? [] : pages, !away && !blurred && !document.hidden && document.hasFocus(), spoken, reopened);
  };
  const update = () => sample(false);
  const reopen = () => { blurred = !document.hasFocus(); sample(true); clock.flush(); };
  const flush = () => { update(); clock.flush(); };
  const focus = () => { blurred = false; update(); };
  const blur = () => { blurred = true; flush(); };
  const hide = () => { away = true; flush(); };
  const show = () => { away = false; blurred = !document.hasFocus(); update(); };
  const events = { focus, blur, pagehide: hide, pageshow: show, [VIEWER_REOPENED]: reopen };
  for (const [name, handler] of Object.entries(events)) window.addEventListener(name, handler);
  document.addEventListener('visibilitychange', flush);
  const subscriptions = [controller?.subscribe(update), controller?.subscribeViewport(update),
    opening?.subscribe(update), pageSpeechModel.subscribe(update)];
  const timer = window.setInterval(flush, 15000);
  update();
  return () => {
    window.clearInterval(timer);
    for (const dispose of subscriptions) dispose?.();
    for (const [name, handler] of Object.entries(events)) window.removeEventListener(name, handler);
    document.removeEventListener('visibilitychange', flush);
    // A controller handoff is not a blur. Stop the timer without splitting the visit.
    clock.sample(Date.now(), 0, [], true);
    clock.flush();
  };
}
