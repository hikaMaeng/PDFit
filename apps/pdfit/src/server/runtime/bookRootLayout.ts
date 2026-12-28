import { createHmac } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath, rename } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { databaseIdentity } from '../accounts/identity.js';
import { copyVerifiedBookRootTree, migrateBookRootFiles } from './bookRootMigration.js';
import { LOCAL_MOUNT, type accountRuntimeConfig } from './config.js';

interface AccountRegistration {
  account_id: string;
  database_name: string;
  state: string;
}
type RuntimeConfig = ReturnType<typeof accountRuntimeConfig>;

export async function ensureBookRootLayout(
  control: Pool,
  config: RuntimeConfig,
  secret: string,
  accountPool: (name: string) => Pool,
  prepareVolumeStorage: (accountId: string) => Promise<{ assetsRoot: string; cacheRoot: string }>,
  relocateFrom?: string,
): Promise<void> {
  const client = await control.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('pdfit configured book root'))");
    await client.query(`CREATE TABLE IF NOT EXISTS pdfit_book_root_layout (
      singleton boolean PRIMARY KEY CHECK (singleton), root text NOT NULL
    )`);
    const root = await realpath(config.booksRoot);
    if (path.relative(root, config.booksRoot) || !(await lstat(root)).isDirectory()) throw new Error('Invalid configured book root.');
    const volumeStorage = path.join(root, '.pdfit-data');
    const storage = config.generatedRoot ?? volumeStorage;
    const marker = path.join(storage, 'installation');
    const token = createHmac('sha256', secret).update('pdfit book root layout v1').digest('hex');
    const { rows: [layout] } = await client.query<{ root: string }>('SELECT root FROM pdfit_book_root_layout WHERE singleton');
    let ownerToken: string | null = null;
    try {
      const directory = await lstat(storage);
      if (!directory.isDirectory() || directory.isSymbolicLink() || path.relative(storage, await realpath(storage))) {
        throw new Error('The reserved volume metadata directory redirects to another path.');
      }
      try {
        const info = await lstat(marker);
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('Invalid book root ownership marker.');
        ownerToken = await readFile(marker, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if ((await readdir(storage)).some((name) => name !== 'installation.pending')) {
          throw new Error('The reserved volume metadata directory is already in use.');
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (config.generatedRoot) {
      // The local generated-data directory replaces a Docker bind mount. Its
      // marker and the actual NAS marker must both identify this installation.
      const volumeMarker = path.join(volumeStorage, 'installation');
      const info = await lstat(volumeMarker);
      if (!layout || !info.isFile() || info.isSymbolicLink() ||
          path.relative(volumeStorage, await realpath(volumeStorage)) || await readFile(volumeMarker, 'utf8') !== token) {
        throw new Error('The generated data and book volume do not belong to the same installation.');
      }
    }
    if (ownerToken !== null && ownerToken !== token || layout && (ownerToken !== token ||
      (layout.root !== root && layout.root !== relocateFrom))) {
      throw new Error('The mounted book root does not match this PDFit installation.');
    }
    if (relocateFrom && (!layout || layout.root !== relocateFrom || root === relocateFrom)) {
      throw new Error('The previous book root does not match the requested relocation.');
    }
    if (layout && !relocateFrom) return;

    const { rows: accounts } = await client.query<AccountRegistration>(
      "SELECT account_id,database_name,state FROM pdfit_account_databases WHERE state<>'deleted' ORDER BY database_name",
    );
    if (!relocateFrom && accounts.length && !config.migrateBookRoot) {
      throw new Error('Set PDFIT_MIGRATE_BOOK_ROOT=1 to move an existing installation to account folders in the configured book root.');
    }
    const { rows: mounts } = await client.query<{ account_id: string; owner: boolean; prefix: string }>(
      `SELECT m.account_id, m.prefix, EXISTS (
         SELECT 1 FROM pdfit_auth_bootstrap b WHERE b.account_id::text=m.account_id
       ) AS owner FROM pdfit_account_mounts m WHERE m.mount_id=$1`, [LOCAL_MOUNT],
    );
    if (mounts.length > 1 || mounts.some((mount) => !mount.owner || mount.prefix !== '' ||
      !accounts.some((account) => account.account_id === mount.account_id && account.state === 'ready'))) {
      throw new Error('The old shared book root cannot be assigned automatically to a single installation owner.');
    }
    for (const account of accounts) {
      if (account.state !== 'ready' || databaseIdentity(account.account_id, secret).database !== account.database_name) {
        throw new Error('Finish pending account changes before moving the book root.');
      }
      const db = accountPool(account.database_name);
      try {
        for (const table of ['library_file_operations', 'pdf_page_edit_pending', 'pdf_chunk_writeback']) {
          const { rows: [relation] } = await db.query<{ name: string | null }>('SELECT to_regclass($1)::text AS name', [table]);
          if (!relation.name) continue;
          const pending = await db.query('SELECT 1 FROM public.' + table + ' LIMIT 1');
          if (pending.rowCount) throw new Error('Finish pending PDF file operations and page edits before moving the book root.');
        }
      } finally { await db.end(); }
    }

    if (relocateFrom) {
      for (const account of accounts) {
        const directories = [path.join(root, account.database_name),
          path.join(storage, account.database_name, 'assets'), path.join(storage, account.database_name, 'cache')];
        for (const directory of directories) {
          const entry = await lstat(directory);
          if (!entry.isDirectory() || entry.isSymbolicLink() || path.relative(directory, await realpath(directory))) {
            throw new Error('The relocated account storage is missing or redirects to another path.');
          }
        }
      }
      const result = await client.query('UPDATE pdfit_book_root_layout SET root=$1 WHERE singleton AND root=$2', [root, relocateFrom]);
      if (result.rowCount !== 1) throw new Error('The configured book root changed during relocation.');
      return;
    }

    const stateDirectory = path.join(config.state, 'config', 'book-root-migration');
    if (ownerToken === null && accounts.length && (await readdir(stateDirectory).catch((error: NodeJS.ErrnoException): string[] => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })).includes('book-root-files-v1.json')) {
      throw new Error('The saved migration expects the original mounted book volume.');
    }
    await mkdir(storage, { recursive: true, mode: 0o2770 });
    if (ownerToken === null) {
      const pending = path.join(storage, 'installation.pending');
      // A retry can rewrite only this installation's unfinished marker.
      let markerFile;
      try {
        markerFile = await open(pending, 'wx', 0o640);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const pendingStat = await lstat(pending);
        if (!pendingStat.isFile() || pendingStat.isSymbolicLink() ||
              !token.startsWith(await readFile(pending, 'utf8'))) throw new Error('Invalid unfinished book root marker.');
        markerFile = await open(pending, 'w', 0o640);
      }
      if (markerFile) {
        try { await markerFile.writeFile(token); await markerFile.sync(); }
        finally { await markerFile.close(); }
      }
      await rename(pending, marker);
    }
    const legacyOwner = accounts.find((account) => account.account_id === mounts[0]?.account_id);
    if (accounts.length) {
      console.log('[pdfit] Moving existing libraries into account folders on the configured book volume.');
      await mkdir(stateDirectory, { mode: 0o700, recursive: true });
      await migrateBookRootFiles({
        booksRoot: root,
        stateDirectory,
        accounts: accounts.map((account) => ({
          directory: account.database_name,
          legacyBooks: path.join(config.accountsRoot, account.database_name, 'books'),
        })),
        legacyOwnerDirectory: legacyOwner?.database_name,
      });
      console.log('[pdfit] Private book files on the configured volume verified.');
    }
    for (const account of accounts) {
      const previous = path.join(config.accountsRoot, account.database_name);
      const current = await prepareVolumeStorage(account.account_id);
      await Promise.all([
        copyVerifiedBookRootTree(path.join(previous, 'assets'), current.assetsRoot),
        copyVerifiedBookRootTree(path.join(previous, 'cache'), current.cacheRoot),
      ]);
      console.log('[pdfit] Existing account files and generated assets verified on the book volume.');
    }
    await client.query('BEGIN');
    try {
      await client.query('DELETE FROM pdfit_account_mounts WHERE mount_id=$1', [LOCAL_MOUNT]);
      await client.query('INSERT INTO pdfit_book_root_layout (singleton,root) VALUES (true,$1)', [root]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    try { await client.query("SELECT pg_advisory_unlock(hashtext('pdfit configured book root'))"); }
    finally { client.release(); }
  }
}
