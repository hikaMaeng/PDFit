import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { diffPdfSource, readPdfSource } from './snapshot.js';
import type { createSharedFolderJournal } from './journal.js';

export async function createSharedPdfSource(
  rootId: string,
  path: string,
  journal: ReturnType<typeof createSharedFolderJournal>,
  contents = true,
) {
  const root = await realpath(path);
  const identity = await stat(root, { bigint: true });
  if (!identity.isDirectory()) throw new Error('The shared source is not a directory.');
  function change(mutate?: (root: string) => Promise<void>): Promise<void> {
    return journal.reconcile(rootId, randomUUID(), async (previous) => {
      const actual = await realpath(path);
      const currentIdentity = await stat(actual, { bigint: true });
      if (actual !== root || currentIdentity.dev !== identity.dev || currentIdentity.ino !== identity.ino) {
        throw new Error('The registered source directory is unavailable.');
      }
      if (mutate) await mutate(root);
      return diffPdfSource(previous, await readPdfSource(root, contents));
    });
  }

  return { refresh: () => change(), change };
}