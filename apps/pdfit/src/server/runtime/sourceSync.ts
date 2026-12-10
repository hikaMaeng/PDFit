import path from 'node:path';
import { createSharedPdfSource } from '../shared-folders/source.js';
import type { createSharedFolderJournal } from '../shared-folders/index.js';
import type { AccountMountGrant } from '../accounts/index.js';
import type { createAccountWorkspace } from './workspace.js';
import { LOCAL_MOUNT } from './config.js';

type Workspace = Awaited<ReturnType<typeof createAccountWorkspace>>;

export function createPhysicalSourceSync(
  root: string,
  rootLabel: string,
  journal: ReturnType<typeof createSharedFolderJournal>,
  active: () => Promise<Array<{ workspace: Workspace; grant: AccountMountGrant; release(): void }>>,
) {
  let source: ReturnType<typeof createSharedPdfSource> | undefined;
  let observing: Promise<void> | undefined;
  let writes = Promise.resolve();
  let scanned = false;
  const applies = new WeakMap<Workspace, Promise<void>>();
  const applied = new WeakMap<Workspace, string>();

  async function synchronize(workspace: Workspace, grant: AccountMountGrant) {
    if (!scanned) return;
    const current = await journal.latestSequence(LOCAL_MOUNT);
    if (applied.get(workspace) === current) return;
    await journal.sync({ pool: workspace.scope.pool, rootId: LOCAL_MOUNT, prefix: grant.prefix });
    await workspace.assembly.watcher.refresh();
    // Keep personal data attached to missing files. Only the live book index is hidden until the file reappears.
    const pool = workspace.scope.pool;
    const { rows } = await pool.query<{ path: string }>(
      'SELECT path FROM shared_file_projection WHERE root_id=$1 AND present', [LOCAL_MOUNT],
    );
    const files = rows.flatMap(({ path: fullPath }) => {
      if (grant.prefix && !fullPath.startsWith(grant.prefix + '/')) return [];
      const relative = grant.prefix ? fullPath.slice(grant.prefix.length + 1) : fullPath;
      const split = relative.lastIndexOf('/');
      return [{ folder: split < 0 ? rootLabel : relative.slice(0, split), filename: path.posix.basename(relative) }];
    });
    await pool.query(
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
    applied.set(workspace, current);
    workspace.assembly.watcher.bus.emit('change', 'folders-changed');
    workspace.assembly.watcher.bus.emit('change', 'favorites-changed');
  }

  async function apply(workspace: Workspace, grant: AccountMountGrant) {
    const pending = applies.get(workspace);
    if (pending) return pending;
    const task = synchronize(workspace, grant).finally(() => applies.delete(workspace));
    applies.set(workspace, task);
    return task;
  }

  function refresh(): Promise<void> {
    observing ??= (async () => {
      source ??= createSharedPdfSource(LOCAL_MOUNT, root, journal, false)
        .catch((error) => { source = undefined; throw error; });
      await (await source).refresh();
      scanned = true;
      const results = await Promise.allSettled((await active()).map(async ({ workspace, grant, release }) => {
        try { await apply(workspace, grant); } finally { release(); }
      }));
      for (const item of results) if (item.status === 'rejected') {
        console.warn('[pdfit] a library account could not be reconciled:', item.reason?.message ?? 'unknown');
      }
    })().finally(() => { observing = undefined; });
    return observing;
  }

  async function ensureScanned() {
    if (!scanned) await refresh().catch((error) => console.warn('[pdfit] local library is unavailable:', error.message));
  }

  function write(operation: (reconcile: (changed: () => boolean) => void) => Promise<void>): Promise<void> {
    const next = writes.then(async () => {
      await observing?.catch(() => undefined);
      let changed = () => false;
      await operation((predicate) => { changed = predicate; });
      // Even a failed request can have committed the physical file before a DB error.
      if (changed()) await refresh();
      else void refresh().catch(() => undefined);
    });
    writes = next.catch(() => undefined);
    return next;
  }
  function physicalWriteCompleted(): void {
    // A queued rename or delete can finish after the HTTP response and its first observation.
    const beforeCompletion = observing;
    void (async () => {
      await beforeCompletion?.catch(() => undefined);
      await refresh();
    })().catch((error: unknown) => {
      console.warn('[pdfit] could not observe a completed source operation:', error instanceof Error ? error.message : 'unknown');
    });
  }

  return { apply, refresh, ensureScanned, write, physicalWriteCompleted };
}
