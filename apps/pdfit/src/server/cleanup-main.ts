import 'dotenv/config';
import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { Pool } from 'pg';
import { cleanLibrary, cleanOrphanChunks } from '@pdfit/pdfit/server/postgres';
import { databaseIdentity } from './accounts/identity.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, accountRuntimeConfig, readRuntimeSecrets } from './runtime/config.js';

// A separate offline command. No maintenance listener, bootstrap, schema creation
// or directory creation on either a preview or a real cleanup.
const [target, ...args] = process.argv.slice(2);
if (!(target === '--all' || /^pdfit_a_[a-f0-9]{40}$/.test(target)) ||
    args.some(arg => !['--apply','--include-metadata','--dev-cache'].includes(arg))) {
  throw new Error('Usage: node cleanup-main.js <database|--all> [--apply] [--include-metadata | --dev-cache]');
}
const config = accountRuntimeConfig();
const guest = args.includes('--dev-cache');
if (guest) {
  if (process.env.PDFIT_BACKGROUND_TASKS !== 'off' || !config.generatedRoot || args.includes('--include-metadata')) {
    throw new Error('Development cleanup requires a separate generated directory and disabled background tasks');
  }
} else if (config.remoteDatabase || process.env.PDFIT_BACKGROUND_TASKS === 'off') throw new Error('Run on the database host');
const secrets = await readRuntimeSecrets(config.runtimeFile);
const connection = { host: config.pgHost, port: config.pgPort, connectionTimeoutMillis: 10000 };
const control = new Pool({ ...connection, database: ACCOUNT_DATABASE, user: AUTH_ROLE, password: secrets.authPassword });
const apply = args.includes('--apply');
try {
  const { rows } = await control.query(`SELECT account_id,database_name,runtime_role FROM pdfit_account_databases
    WHERE state='ready' AND ($1='--all' OR database_name=$1) ORDER BY database_name`,[target]);
  if (!rows.length) throw new Error('No matching registered account');
  for (const row of rows) {
    const identity = databaseIdentity(row.account_id,secrets.secret);
    const database = identity.database;
    if (database !== row.database_name || identity.role !== row.runtime_role) throw new Error('Account mismatch');
    const booksRoot = path.join(config.booksRoot,database);
    const assetsRoot = path.join(config.generatedRoot ?? path.join(config.booksRoot,'.pdfit-data'),database,'assets');
    const pool = new Pool({ ...connection, database, user: identity.role, password: identity.password });
    try {
      if (guest) {
        const generated = path.dirname(assetsRoot);
        if (path.relative(generated,await realpath(generated)) || path.relative(booksRoot,generated)==='') {
          throw new Error('Invalid development cache root');
        }
        const chunks = await cleanOrphanChunks(pool,{
          cacheRoot:path.join(generated,'__chunk'),rootFolderName:config.booksRootName,
        },apply);
        console.log(JSON.stringify({database, apply, development:true, chunks}));
        continue;
      }
      for (const dir of [booksRoot,assetsRoot]) {
        if (!(await lstat(dir)).isDirectory() || path.relative(dir,await realpath(dir))) throw new Error('Unsafe account path');
      }
      if (apply && (await pool.query(`SELECT FROM pg_stat_activity WHERE datname=current_database()
        AND pid<>pg_backend_pid() AND (backend_type='client backend' OR backend_type IS NULL)`)).rowCount) throw new Error('Stop the PDFit server before cleanup');
      console.log(JSON.stringify({ database, ...await cleanLibrary(pool,{
        booksRoot, assetsRoot, rootFolderName: config.booksRootName, apply, includeMetadata: args.includes('--include-metadata'),
      }) }));
    } catch (error) {
      console.error(database, error instanceof Error ? error.message : 'Cleanup failed');
      process.exitCode = 1;
    } finally { await pool.end(); }
  }
} finally { await control.end(); }
