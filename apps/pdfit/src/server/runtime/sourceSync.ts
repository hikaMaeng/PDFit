import type { createAccountWorkspace } from './workspace.js';

type Workspace = Awaited<ReturnType<typeof createAccountWorkspace>>;

// Preserve pre-catalog empty directories once. PDFit mutations maintain the
// catalog afterwards. An external directory scan must never hide indexed books.
export function createPrivateSourceSync(workspace: Workspace): () => Promise<void> {
  const catalog = workspace.metadataStore.readerCatalog;
  return () => catalog.importOnce('folders', async () => {
    const names = await workspace.assembly.filesystem.listChildFolderNames();
    await catalog.rememberFolders([...names]);
    workspace.assembly.watcher.bus.emit('change', 'folders-changed');
  });
}
