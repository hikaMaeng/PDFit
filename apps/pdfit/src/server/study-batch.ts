import 'dotenv/config';
import path from 'node:path';
import { Pool } from 'pg';
import { PostgresMetadataStore, createStudyEducationStore, submitStudyBatch, rebuildBatchOutline, syncBatchOutline } from '@pdfit/pdfit/server/postgres';
import { createAccountScopeRegistry } from './accounts/index.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, accountRuntimeConfig, readRuntimeSecrets } from './runtime/config.js';

// Container-local administration. The owner is resolved by the same registry as the HTTP server.
async function main() {
  const args = process.argv.slice(2);
  const [action, target, language, setId, count] = args;
  const syncOutline = action === 'sync-outline';
  const invalidSync = syncOutline && (args.length > 4 || !/^[1-9]\d*$/.test(language ?? '') ||
    !Number.isSafeInteger(Number(language)) || (setId !== undefined && !/^[0-9a-f]{64}$/.test(setId)));
  if (!target || invalidSync || (action === 'start' ? !language || !setId || !/^[1-9]\d*$/.test(count ?? '') :
    !['plan', 'pause', 'resume', 'retry', 'rebuild-outline', 'sync-outline'].includes(action))) {
    throw new Error('Usage: study-batch plan TAG | start TAG LANGUAGE SET_ID EXPECTED_COUNT | pause|resume|retry BATCH_ID | rebuild-outline|sync-outline BATCH_ID BOOK_NUMBER [PREVIEW_HASH]');
  }
  const config = accountRuntimeConfig();
  const secrets = await readRuntimeSecrets(config.runtimeFile);
  const connection = { host: '127.0.0.1', port: config.pgPort };
  const control = new Pool({ ...connection, database: ACCOUNT_DATABASE, user: AUTH_ROLE, password: secrets.authPassword, max: 2 });
  const registry = createAccountScopeRegistry({
    control, connection, secret: secrets.secret, accountsRoot: config.accountsRoot,
    bookVolumeRoot: config.booksRoot, generatedRoot: config.generatedRoot, maxActiveAccounts: 1,
  });
  try {
    const owner = await control.query<{ account_id: string }>(
      "SELECT b.account_id FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id=b.account_id::text WHERE d.state='ready'",
    );
    if (owner.rows.length !== 1) throw new Error('Owner unavailable');
    const scope = await registry.get(owner.rows[0].account_id);
    if (action === 'rebuild-outline' || syncOutline) {
      const editOutline = syncOutline ? syncBatchOutline : rebuildBatchOutline;
      console.log(JSON.stringify(await editOutline(scope.pool, target, Number(language), setId)));
      return;
    }
    const metadata = new PostgresMetadataStore(scope.pool, path.join(scope.assetsRoot, 'bookmarks'));
    const sets = await createStudyEducationStore(scope.pool).library.list();
    const books = action === 'start' || action === 'plan' ?
      (await metadata.listBooksByTag(target)).map(({ folder, filename }) => ({ folder, filename })) : [];
    if (action === 'plan') {
      console.log(JSON.stringify({ tag: target, count: books.length, books, sets }));
      return;
    }
    if (action === 'start' && books.length !== Number(count)) throw new Error('Tag count changed');
    const batch = await submitStudyBatch(scope.pool, metadata, sets, action === 'start'
      ? { action, tag: target, language, setId, books } : { action, id: target });
    console.log(JSON.stringify({ id: batch.id, status: batch.status, count: batch.books.length, tag: batch.tag }));
    await control.query('NOTIFY pdfit_owner_batch');
  } finally {
    await registry.close();
    await control.end();
  }
}
main().catch(error => {
  console.error('Study batch command failed', error instanceof Error ? error.message || error.constructor.name : 'unknown');
  process.exitCode = 1;
});
