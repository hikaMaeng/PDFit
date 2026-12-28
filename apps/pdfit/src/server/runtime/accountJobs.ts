import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { MaintenanceAction } from './maintenanceClient.js';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
type Job = MaintenanceAction | 'startup';
const actions = new Set<Job>(['startup', 'provision', 'begin-deletion', 'delete']);
const timeout = 180_000;

// No request data enters a command line. Only the fixed, non-interactive job
// can read the PostgreSQL admin file. Both accounts have access to this directory.
async function startTask() {
  await promisify(execFile)(path.join(process.env.SystemRoot!, 'System32', 'schtasks.exe'),
    ['/Run', '/TN', 'PDFit-AccountJob'], { windowsHide: true, timeout: 10000 });
}

export async function requestJob(directory: string, action: Job, id: string, start = startTask) {
  if (!actions.has(action) || !(action === 'startup' ? id === 'all' : uuid.test(id))) throw new Error('Invalid account job.');
  const until = Date.now() + timeout;
  const name = [until, randomUUID(), action, id].join('.');
  const file = path.join(directory, name);
  await writeFile(file + '.new', '', { flag: 'wx' });
  try {
    let retryAt = 0;
    while (Date.now() < until) {
      const names = await readdir(directory);
      if (names.includes(name + '.ok')) return;
      if (names.includes(name + '.failed')) throw new Error('Account job failed.');
      // Task Scheduler ignores duplicate starts while a previous batch exits.
      if (names.includes(name + '.new') && Date.now() >= retryAt) {
        await start();
        retryAt = Date.now() + 2000;
      }
      await delay(150);
    }
    throw new Error('Account job timed out.');
  } finally {
    for (const suffix of ['.new', '.ok', '.failed']) {
      await unlink(file + suffix).catch((e) => { if (e.code !== 'ENOENT') throw e; });
    }
  }
}

export async function runJobs(directory: string, perform: (action: Job, id: string) => Promise<void>) {
  for (const name of await readdir(directory)) {
    const [expires, key, action, id, state, ...extra] = name.split('.');
    if (extra.length || !/^\d{13}$/.test(expires) || !uuid.test(key) || !actions.has(action as Job) ||
        !(action === 'startup' ? id === 'all' : uuid.test(id)) || !['new', 'running', 'ok', 'failed'].includes(state)) continue;
    const file = path.join(directory, name);
    if (Number(expires) <= Date.now()) {
      await unlink(file).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      continue;
    }
    if (state !== 'new' || Number(expires) > Date.now() + timeout) continue;
    const base = file.slice(0, -3);
    // Claim exclusively even on Windows, where two overlapping renames may
    // both succeed if both handles were opened before the first rename.
    try { await writeFile(base + 'running', '', { flag: 'wx' }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
    try { await unlink(file); }
    catch (e) {
      await unlink(base + 'running');
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    let result = 'ok';
    try { await perform(action as Job, id); }
    catch (e) {
      result = 'failed';
      console.error('[account job]', action, e instanceof Error ? e.message : 'failed');
    }
    await rename(base + 'running', base + result);
  }
}
