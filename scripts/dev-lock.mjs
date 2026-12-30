import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// An OS-backed SQLite write lock is released on exit, including a crashed owner.
// There are no tables or user data. A waiter verifies the owner's result once.
export function withDevLock(directory, action, waitMs = 900_000) {
  mkdirSync(directory, { recursive: true });
  const lock = new DatabaseSync(path.join(directory, 'dev-finish.lock'));
  try {
    let waited = false;
    try {
      lock.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if (error.errcode !== 5) throw error;
      if (!waitMs) throw new Error('DEV_BUSY: another development check is running');
      waited = true;
      console.log('[dev] waiting for the active development check');
      lock.exec('PRAGMA busy_timeout=' + Number(waitMs));
      lock.exec('BEGIN IMMEDIATE');
    }
    return action(waited);
  } finally {
    lock.close();
  }
}
