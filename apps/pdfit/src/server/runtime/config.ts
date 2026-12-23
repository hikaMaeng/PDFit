import path from 'node:path';
import { readFile } from 'node:fs/promises';

function positiveInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const result = value ? Number(value) : fallback;
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum) throw new Error('Invalid PDFit runtime limit.');
  return result;
}

export function accountRuntimeConfig(env = process.env) {
  if (!env.BOOKS_ROOT) throw new Error('BOOKS_ROOT is required.');
  const port = positiveInteger(env.SERVER_PORT, 15201, 10000, 59999);
  const publicPort = positiveInteger(env.PDFIT_STANDALONE_PORT, 15203, 10000, 59999);
  const state = path.resolve(env.PDFIT_ACCOUNT_DATA ?? '/app/data/pdfit-accounts');
  const booksRoot = path.resolve(env.BOOKS_ROOT);
  const baseURL = env.PDFIT_AUTH_ORIGIN || 'http://127.0.0.1:' + publicPort;
  const trustedOrigins = [...new Set([baseURL, 'http://127.0.0.1:' + publicPort, 'http://localhost:' + publicPort])].filter((value) => value !== baseURL);
  return {
    port, state, baseURL, trustedOrigins, listenHost: env.PDFIT_LISTEN_HOST,
    requireOwnerBootstrap: env.PDFIT_REQUIRE_OWNER_BOOTSTRAP === '1',
    socketPath: env.PDFIT_MAINTENANCE_SOCKET ?? '/run/pdfit-account/maintenance.sock',
    maintenancePort: env.PDFIT_MAINTENANCE_PORT ? positiveInteger(env.PDFIT_MAINTENANCE_PORT, 0, 10000, 59999) : undefined,
    runtimeFile: path.join(state, 'config', 'runtime.json'),
    accountsRoot: path.join(state, 'accounts'),
    booksRoot,
    generatedRoot: env.PDFIT_GENERATED_ROOT ? path.resolve(env.PDFIT_GENERATED_ROOT) : undefined,
    migrateBookRoot: env.PDFIT_MIGRATE_BOOK_ROOT === '1',
    booksRootName: env.BOOKS_ROOT_NAME ?? 'PDF library',
    legacyDatabase: env.PGDATABASE ?? 'books',
    legacyDirectory: path.resolve(env.PDFIT_LEGACY_DATA_ROOT ?? '/app/data'),
    pgPort: positiveInteger(env.PGPORT, 5432, 1, 65535),
    maximumUpload: positiveInteger(env.MAX_UPLOAD_MB, 2048, 1, 10240) * 1024 * 1024,
  };
}

export interface AccountRuntimeSecrets {
  secret: string;
  authPassword: string;
  journalPassword: string;
}

export async function readRuntimeSecrets(file: string): Promise<AccountRuntimeSecrets> {
  const parsed = JSON.parse(await readFile(file, 'utf8')) as AccountRuntimeSecrets;
  if ([parsed.secret, parsed.authPassword, parsed.journalPassword].some((value) =>
    typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))) throw new Error('Invalid PDFit account runtime secret file.');
  return parsed;
}

export const ACCOUNT_DATABASE = 'pdfit_control';
export const AUTH_ROLE = 'pdfit_auth_runtime';
export const JOURNAL_ROLE = 'pdfit_source_runtime';
export const LOCAL_MOUNT = 'local-books';
