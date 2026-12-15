import type { RegistrationScanStore } from '../../shared/index.js';
import type { OcrScanService } from './ocrScan.js';

/** One book at a time per workspace. Only the database holds the backlog. */
export function createRegistrationScans(store: RegistrationScanStore, scan: OcrScanService, log: (message: string) => void) {
  let active = false;
  let requested = false;
  let current: { folder: string; filename: string } | undefined;

  async function drain() {
    do {
      requested = false;
      const book = await store.next();
      if (!book) continue;
      const { folder, filename, nextPage, stamp } = book;
      current = { folder, filename };
      let claimFailed = false;
      await scan.runRegistration(folder, filename, nextPage, {
        stamp,
        async claim(page) {
          try {
            return await store.claim(book, page);
          } catch (error) {
            claimFailed = true;
            throw error;
          }
        },
      });
      // A DB failure leaves the unclaimed page for the next scheduler plan.
      if (claimFailed) throw new Error('Could not advance registration scan.');
      await store.finish(book);
      current = undefined;
      requested = true;
    } while (requested);
  }

  function wake() {
    requested = true;
    if (active) return;
    active = true;
    void drain().catch(() => log('Could not drain registration scans.')).finally(() => {
      active = false;
      current = undefined;
      if (requested) wake();
    });
  }

  return { wake, active: () => active, current: () => current };
}
