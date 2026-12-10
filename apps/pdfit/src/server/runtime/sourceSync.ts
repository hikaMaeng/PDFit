import path from 'node:path';
import { readPdfSource } from '../shared-folders/snapshot.js';
import type { createAccountWorkspace } from './workspace.js';

type Workspace = Awaited<ReturnType<typeof createAccountWorkspace>>;

export function createPrivateSourceSync(workspace: Workspace): () => Promise<void> {
  let observing: Promise<void> | undefined;

  async function reconcile(): Promise<void> {
    await workspace.assembly.watcher.refresh();
    const { rootFolderName } = workspace.assembly.filesystem;
    const files = (await readPdfSource(workspace.booksRoot, false)).map(({ path: relative }) => {
      const parent = path.posix.dirname(relative);
      return {
        folder: parent === '.' ? rootFolderName : parent,
        filename: path.posix.basename(relative),
      };
    });
    // A full successful scan can hide missing PDFs while preserving personal metadata.
    const result = await workspace.scope.pool.query(
      `WITH observed AS (
         SELECT folder,filename FROM jsonb_to_recordset($1::jsonb) AS file(folder text,filename text)
       ), availability AS (
         SELECT b.folder,b.filename,(o.folder IS NOT NULL) AS present
         FROM books b LEFT JOIN observed o USING (folder,filename)
       )
       UPDATE books b SET available=a.present FROM availability a
       WHERE (b.folder,b.filename)=(a.folder,a.filename) AND b.available IS DISTINCT FROM a.present`,
      [JSON.stringify(files)],
    );
    if (result.rowCount) {
      workspace.assembly.watcher.bus.emit('change', 'folders-changed');
      workspace.assembly.watcher.bus.emit('change', 'favorites-changed');
    }
  }

  return () => observing ??= reconcile().finally(() => { observing = undefined; });
}
