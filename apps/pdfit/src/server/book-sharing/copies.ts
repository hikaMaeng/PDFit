import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { localPdfStat, type createPdfitCommonRouterAssembly } from '@pdfit/pdfit/server';
import type { PostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import type { InboxBook } from '@pdfit/pdfit/common/protocol/book-sharing';
import type { AccountScope } from '../accounts/index.js';
import { BookSharingError, fingerprintPdf, pdfShareStamp, sharedPdfPath } from './files.js';
import { transaction, type BookShareStore, type SharedObject } from './store.js';

type Assembly = ReturnType<typeof createPdfitCommonRouterAssembly>;
type Copy = { grant_id: string; folder: string; filename: string };

// Match the reader's millisecond rounding. SMB can finalize mtime only after the writer closes.
async function copyStat(fs: Assembly['filesystem'], target: string) {
  const stat = await localPdfStat(fs.volume, target, fs.checkLocalPath);
  return { size: Number(stat.size), modified: new Date(Math.round(Number(stat.mtimeNs) / 1e6)).toISOString(),
    stamp: pdfShareStamp(stat) };
}

// Write a separate inode. A page edit must never change the digest object or another account's file.
async function copyPdf(fs: Assembly['filesystem'], source: string, target: string, { size, digest }: SharedObject) {
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const output = await fs.volume.run(async () => {
      await fs.checkLocalPath?.(target, true);
      return open(target, 'wx', 0o640);
    });
    try {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      const hash = createHash('sha256');
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (!bytesRead) throw new BookSharingError(409, 'SOURCE_CHANGED');
        const chunk = buffer.subarray(0, bytesRead);
        hash.update(chunk);
        await fs.volume.run(() => output.writeFile(chunk));
        offset += bytesRead;
      }
      if (hash.digest('hex') !== digest) throw new BookSharingError(409, 'SOURCE_CHANGED');
      await fs.volume.run(() => output.sync());
      await output.close();
      const saved = await copyStat(fs, target);
      if (saved.size !== size) throw new BookSharingError(409, 'SOURCE_CHANGED');
      return saved.modified;
    } catch (error) {
      if (output.fd !== -1) await output.close();
      await fs.volume.run(() => unlink(target)).catch(() => undefined);
      throw error;
    }
  } finally { await input.close(); }
}

export function createInboxCopies(
  { accountId, pool }: Pick<AccountScope, 'accountId' | 'pool'>,
  { filesystem: fs, watcher, fileOperations, readyForFileChange }: Pick<Assembly, 'filesystem' | 'watcher' | 'fileOperations' | 'readyForFileChange'>,
  metadata: PostgresMetadataStore, store: BookShareStore, root: string,
) {
  const folder = fs.isRootFolder('공유함') ? '공유받은 책' : '공유함';
  let checked = -1;
  let grants: SharedObject[] = [];
  let pending: Promise<void> | undefined;
  let importing: Promise<void> | undefined;
  const byPath = new Map<string, string>();
  const verified = new Map<string, Promise<void>>();
  watcher.bus.on('change', event => { if (event === 'folders-changed') store.invalidate(); });

  async function register(book: SharedObject) {
    const version = book.versionId ?? book.id;
    const directory = fs.getFolderPath(folder);
    const base = book.name.replace(/[/\\?%*:|"<>]/g, '_');
    if (!/\.pdf$/i.test(base)) throw new BookSharingError(422, 'INVALID_PDF');
    await fs.volume.run(async () => {
      await fs.checkLocalPath?.(directory, true);
      await mkdir(directory, { recursive: true });
    });
    for (let index = 1; ; index++) {
      let stem = base.slice(0, -4);
      const suffix = index === 1 ? base.slice(-4) : ' (' + index + ').pdf';
      while (Buffer.byteLength(stem + suffix) > 255) stem = stem.slice(0, -1);
      const filename = stem + suffix;
      const ref = { folder, filename };
      const target = fs.getFilePath(folder, filename);
      const busy = await pool.query(`SELECT 1 FROM books WHERE (folder,filename)=($1,$2)
        UNION ALL SELECT 1 FROM library_file_operations WHERE ($1,$2) IN
          ((source_folder,source_filename),(destination_folder,destination_filename))`, [folder, filename]);
      if (busy.rowCount) continue;
      const persist = () => watcher.mutateFiles(async () => {
        const modified_at = await copyPdf(fs, sharedPdfPath(root, book.digest), target, book);
        try {
          await transaction(pool, async client => {
            await metadata.syncBooks([{ ...ref, modified_at, size: book.size }], client);
            await client.query(`INSERT INTO book_sharing_library (book_id,digest) VALUES ($1,$2)
              ON CONFLICT DO NOTHING`, [version, book.digest]);
            await client.query('INSERT INTO book_sharing_copies(grant_id,book_id,folder,filename) VALUES($1,$2,$3,$4)',
              [book.id, version, folder, filename]);
            await client.query(`INSERT INTO reading_progress(folder,filename,page,updated_at)
              SELECT $2,$3,page,updated_at FROM book_sharing_library WHERE book_id=$1 AND page IS NOT NULL
              ON CONFLICT DO NOTHING`, [version, folder, filename]);
            await client.query(`INSERT INTO viewer_state(folder,filename,page,updated_at,view_mode,fit_mode)
              SELECT $2,$3,page,updated_at,'single','none' FROM book_sharing_library WHERE book_id=$1 AND page IS NOT NULL
              ON CONFLICT DO NOTHING`, [version, folder, filename]);
          });
        } catch (error) {
          // An uncertain COMMIT must not remove an indexed file.
          const saved = await pool.query('SELECT 1 FROM books WHERE (folder,filename)=($1,$2)', [folder, filename]);
          if (!saved.rowCount) await fs.volume.run(() => unlink(target));
          throw error;
        }
      });
      try {
        if (fileOperations) await fileOperations.withPaths([ref], persist);
        else await persist();
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }

  function notify() {
    for (const event of ['folders-changed', 'tags-changed', 'favorites-changed']) watcher.bus.emit('change', event);
  }

  // An account can reach a received book from search, a tag, a favorite or an old viewer URL.
  // Reconcile revocations before any of those routes can open the local copy.
  async function check() {
    while (checked !== store.generation()) {
      if (!pending) pending = (async () => {
        const generation = store.generation();
        const [incoming, { rows }] = await Promise.all([
          store.incoming(accountId),
          // A copy keeps its path until the disk confirms the deletion. One that is already
          // registered for deletion needs nothing more, so leave it out.
          pool.query<Copy>(`SELECT grant_id,folder,filename FROM book_sharing_copies c WHERE folder IS NOT NULL
            AND NOT EXISTS (SELECT FROM library_file_operations o
              WHERE (o.source_folder,o.source_filename)=(c.folder,c.filename) AND o.destination_folder IS NULL)`),
        ]);
        byPath.clear();
        const active = new Set(incoming.map(book => book.id));
        for (const id of verified.keys()) if (!active.has(id)) verified.delete(id);
        if (rows.length) {
          for (const row of rows) {
            if (active.has(row.grant_id)) {
              byPath.set(JSON.stringify([row.folder, row.filename]), row.grant_id);
              continue;
            }
            if (!fileOperations) throw new Error('File operations are required for shared copies.');
            // The row can be purged or moved after it was listed. The path may then hold
            // another file, so skip it without failing the request that ran this check.
            const gone = new Error('The shared copy moved or is already removed.');
            try {
              await fileOperations.enqueue({ folder: row.folder, filename: row.filename }, null, async ref => {
                await readyForFileChange?.(ref);
                const current = await pool.query(`SELECT 1 FROM book_sharing_copies
                  WHERE grant_id=$1 AND (folder,filename)=($2,$3)`, [row.grant_id, ref.folder, ref.filename]);
                if (!current.rowCount) throw gone;
              });
            } catch (error) {
              if (error !== gone) throw error;
              continue;
            }
            notify();
          }
        }
        grants = incoming;
        checked = generation;
      })().finally(() => { pending = undefined; });
      await pending;
    }
  }

  // Only inspect a received PDF when opened. Never scan the volume while listing a library.
  async function prepareRead(folder: string, filename: string) {
    const id = byPath.get(JSON.stringify([folder, filename]));
    if (!id) return;
    const running = verified.get(id);
    if (running) return running;
    const repair = async () => {
      const { rows: [copy] } = await pool.query<{ modified_at: string; size: number; digest: string }>(`
        SELECT b.modified_at,b.size::float8 AS size,l.digest FROM book_sharing_copies c
        JOIN books b USING(folder,filename) JOIN book_sharing_library l ON l.book_id=c.book_id
        WHERE c.grant_id=$1 AND (b.folder,b.filename)=($2,$3) AND b.available
          AND NOT EXISTS (SELECT FROM pdf_page_edit_versions WHERE (folder,filename)=($2,$3))
          AND NOT EXISTS (SELECT FROM pdf_page_edit_pending WHERE (folder,filename)=($2,$3))
      `, [id, folder, filename]);
      if (!copy) return;
      const target = fs.getFilePath(folder, filename);
      const actual = await copyStat(fs, target);
      if (actual.modified === copy.modified_at || actual.size !== copy.size) return;
      const current = await fingerprintPdf(fs, target, new AbortController().signal);
      if (current.digest !== copy.digest || current.stamp !== actual.stamp) return;
      await pool.query(`UPDATE books b SET modified_at=$4 FROM book_sharing_copies c
        WHERE c.grant_id=$1 AND (c.folder,c.filename)=($2,$3) AND (b.folder,b.filename)=($2,$3)
          AND b.available AND b.modified_at=$5 AND b.size=$6
          AND NOT EXISTS (SELECT FROM pdf_page_edit_versions WHERE (folder,filename)=($2,$3))
          AND NOT EXISTS (SELECT FROM pdf_page_edit_pending WHERE (folder,filename)=($2,$3))`,
        [id, folder, filename, actual.modified, copy.modified_at, copy.size]);
    };
    const work = fileOperations ? fileOperations.withPaths([{ folder, filename }], repair) : repair();
    verified.set(id, work);
    try { await work; }
    catch (error) { verified.delete(id); throw error; }
  }

  async function list(): Promise<InboxBook[]> {
    if (!importing) importing = (async () => {
      checked = -1;
      await check();
      const incoming = grants;
      if (!incoming.length) return;
      // A null path records a recipient deletion, so refreshing cannot resurrect it.
      const { rows } = await pool.query<{ id: string }>(`
        SELECT grant_id AS id FROM book_sharing_copies
        UNION ALL
        SELECT g.id FROM unnest($1::uuid[], $2::uuid[]) g(id,version)
        JOIN book_sharing_library l ON l.book_id=g.version
        JOIN books b ON (l.local_folder,l.local_filename,l.local_size,l.local_modified_at)
                       =(b.folder,b.filename,b.size,b.modified_at)
      `, [incoming.map(b => b.id), incoming.map(b => b.versionId ?? b.id)]);
      const known = new Set(rows.map(row => row.id));
      let changed = false;
      try {
        const seen = new Set<string>();
        for (const book of incoming) {
          const key = book.from + ':' + book.digest;
          if (seen.has(key)) continue;
          seen.add(key);
          if (known.has(book.id)) continue;
          await register(book);
          changed = true;
        }
      } finally { if (changed) notify(); }
      await check();
    })().finally(() => { importing = undefined; });
    await importing;
    const active = grants;
    const { rows } = await pool.query<InboxBook>(`
      SELECT g.id, g.sender AS "from", g.email AS "fromEmail", c.book_id AS "versionId",
        b.folder,b.filename AS name,b.size::float8 AS size,b.modified_at,
        b.clip_count AS "clipCount", b.clip_count_revision::float8 AS "clipCountRevision",
        ARRAY(SELECT t.name FROM book_tags bt JOIN tags t ON t.id=bt.tag_id
          WHERE (bt.folder,bt.filename)=(b.folder,b.filename) ORDER BY t.name) AS tags
      FROM unnest($1::uuid[],$2::uuid[],$3::text[]) g(id,sender,email)
      JOIN book_sharing_copies c ON c.grant_id=g.id
      JOIN books b USING(folder,filename) WHERE b.available
      ORDER BY b.filename,b.folder
    `, [active.map(b => b.id), active.map(b => b.from), active.map(b => b.fromEmail)]);
    return rows;
  }

  async function dismiss(grantId: string) {
    const removed = await store.revoke(accountId, grantId, root, 'recipient');
    await check();
    return removed;
  }

  // The same received copy can also be deleted from a folder, tag or search result.
  async function dismissFile(folder: string, filename: string) {
    const { rows: [copy] } = await pool.query<{ grant_id: string }>(
      'SELECT grant_id FROM book_sharing_copies WHERE (folder, filename) = ($1, $2)', [folder, filename],
    );
    if (!copy) return false;
    await dismiss(copy.grant_id);
    return true;
  }

  return { check, list, prepareRead, dismiss, dismissFile };
}

export type InboxCopies = ReturnType<typeof createInboxCopies>;
