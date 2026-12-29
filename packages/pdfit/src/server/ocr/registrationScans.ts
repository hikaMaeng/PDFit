import type { RegistrationScanStore } from '../../shared/index.js';
import type { OcrScanService } from './ocrScan.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';

/** One book at a time per workspace. Only the database holds the backlog. */
export function createRegistrationScans(store: RegistrationScanStore, scan: OcrScanService, log: (message: string) => void) {
  let stopped = false;
  let active = false;
  let requested = false;
  let current: { folder: string; filename: string } | undefined;

  async function drain() {
    do {
      requested = false;
      const book = await store.next();
      if (stopped) return;
      if (!book) continue;
      const { folder, filename, nextPage, stamp } = book;
      current = { folder, filename };
      let claimFailed = false;
      const result = await scan.runRegistration(folder, filename, nextPage, {
        stamp,
        async claim(page, token) {
          try {
            return await store.claim(book, page, token);
          } catch (error) {
            claimFailed = true;
            throw error;
          }
        },
      });
      // A DB failure leaves the unclaimed page for the next scheduler plan.
      if (claimFailed) throw new Error('Could not advance registration scan.');
      if (result?.status === 'completed' || result?.failure === 'source-changed') {
        await store.finish(book);
      } else {
        const reason = result?.failure ?? result?.status ?? 'busy';
        log(`Registration scan ${book.id} deferred at page ${result?.failedPage ?? nextPage} (${reason}).`);
        if (!store.defer) return;
        await store.defer(book, reason);
      }
      current = undefined;
      requested = true;
    } while (requested && !stopped);
  }

  function wake() {
    // The backlog belongs to the process that plans. A second drain would claim its pages.
    if (stopped || !pdfitBackgroundTasksEnabled()) return;
    requested = true;
    if (active) return;
    active = true;
    void drain().catch(() => log('Could not drain registration scans.')).finally(() => {
      active = false;
      current = undefined;
      if (requested) wake();
    });
  }

  return { wake, stop() { stopped = true; }, active: () => active, current: () => current };
}
