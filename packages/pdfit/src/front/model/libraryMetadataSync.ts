import { revalidatePdfitMetadataCache, type LibraryMetadataChanges } from '../cache/metadataCache.js';
import { flushMetadataOutbox, hasPendingMetadataOutbox } from '../cache/metadataOutbox.js';
import { backgroundSyncModel } from './backgroundSyncModel.js';

/** Reconciles another device's folder and tag changes without masking local writes. */
export async function synchronizeLibraryMetadata(): Promise<LibraryMetadataChanges | null> {
  if (backgroundSyncModel.getEntries().some((entry) => entry.status !== 'synced')) return null;
  if (await hasPendingMetadataOutbox()) {
    await flushMetadataOutbox();
    if (await hasPendingMetadataOutbox()) return null;
  }
  if (backgroundSyncModel.getEntries().some((entry) => entry.status !== 'synced')) return null;
  const syncVersion = backgroundSyncModel.getSnapshot();
  return revalidatePdfitMetadataCache(async () =>
    !await hasPendingMetadataOutbox()
    && backgroundSyncModel.getSnapshot() === syncVersion);
}
