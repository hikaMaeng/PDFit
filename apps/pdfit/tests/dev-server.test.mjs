// Development-server contract: PGHOST, the background switch and the launcher's refusals.
// Runs against the built app and package (`npm run build:pdfit` first). No database is contacted.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { accountRuntimeConfig, requireGuestWithoutBackgroundTasks } from '../dist/server/runtime/config.js';
import { pdfitBackgroundTasksEnabled, readPdfitTaskSchedulerEnvironment, createPdfitTaskScheduler } from '../../../packages/pdfit/dist/server/tasks/backgroundTasks.js';
import { TaskScheduler } from '../../../packages/pdfit/dist/server/tasks/taskScheduler.js';
import { createRegistrationScans } from '../../../packages/pdfit/dist/server/ocr/registrationScans.js';
import { createStudyBatchRouter } from '../../../packages/pdfit/dist/server/study-comic/batchRouter.js';
import { DEV_ORIGIN, devEnvTemplate, devEnvironment, devEnvironmentProblems, parseEnvFile } from '../../../scripts/dev-server.mjs';

const base = { BOOKS_ROOT: path.resolve('books') };
const tick = () => new Promise(resolve => setImmediate(resolve));

async function withSwitch(value, work) {
  const previous = process.env.PDFIT_BACKGROUND_TASKS;
  if (value === undefined) delete process.env.PDFIT_BACKGROUND_TASKS;
  else process.env.PDFIT_BACKGROUND_TASKS = value;
  try { return await work(); }
  finally {
    if (previous === undefined) delete process.env.PDFIT_BACKGROUND_TASKS;
    else process.env.PDFIT_BACKGROUND_TASKS = previous;
  }
}

test('PGHOST defaults to loopback and any other host marks a guest process', () => {
  const local = accountRuntimeConfig(base);
  assert.deepEqual([local.pgHost, local.remoteDatabase], ['127.0.0.1', false]);
  for (const host of ['127.0.0.1', '::1', 'localhost', '']) {
    assert.equal(accountRuntimeConfig({ ...base, PGHOST: host }).remoteDatabase, false, host);
  }
  const guest = accountRuntimeConfig({ ...base, PGHOST: '192.168.0.31', PGPORT: '15432' });
  assert.deepEqual([guest.pgHost, guest.pgPort, guest.remoteDatabase], ['192.168.0.31', 15432, true]);
  assert.throws(() => accountRuntimeConfig({ ...base, PGHOST: 'db host;' }), /Invalid PGHOST/);
});

test('a guest process cannot carry maintenance settings or plan background work', () => {
  for (const extra of [{ PDFIT_MAINTENANCE_PORT: '15204' }, { PDFIT_POSTGRES_ADMIN_PASSWORD_FILE: 'admin.txt' }, { PDFIT_MIGRATE_BOOK_ROOT: '1' }]) {
    assert.throws(() => accountRuntimeConfig({ ...base, PGHOST: '192.168.0.31', ...extra }), /remote PGHOST/);
    assert.doesNotThrow(() => accountRuntimeConfig({ ...base, ...extra }), 'the owning installation keeps these settings');
  }
  assert.throws(() => requireGuestWithoutBackgroundTasks({ remoteDatabase: true }, true), /PDFIT_BACKGROUND_TASKS=off/);
  assert.doesNotThrow(() => requireGuestWithoutBackgroundTasks({ remoteDatabase: true }, false));
  assert.doesNotThrow(() => requireGuestWithoutBackgroundTasks({ remoteDatabase: false }, true));
});

test('PDFIT_BACKGROUND_TASKS is on unless it says off, and rejects anything else', () => {
  assert.deepEqual([{}, { PDFIT_BACKGROUND_TASKS: '' }, { PDFIT_BACKGROUND_TASKS: 'on' }, { PDFIT_BACKGROUND_TASKS: 'off' }]
    .map(env => pdfitBackgroundTasksEnabled(env)), [true, true, true, false]);
  assert.throws(() => pdfitBackgroundTasksEnabled({ PDFIT_BACKGROUND_TASKS: '0' }), /on or off/);
  assert.equal('periodic' in readPdfitTaskSchedulerEnvironment({ PDFIT_BACKGROUND_TASKS: 'off' }), false, 'the timing settings keep their shape');
});

test('a scheduler with the switch off never plans and still runs what is submitted', async () => {
  const ran = [];
  const runner = { size: 1, idleSlots: 1, close: async () => {},
    run: async task => { ran.push(task.key); return { ok: true, result: null, durationMs: 1 }; } };
  let plans = 0;
  let continuations = 0;
  const scheduler = new TaskScheduler({ intervalMs: 20, initialDelayMs: 0, concurrency: 1, runner, periodic: false });
  scheduler.register({ type: 'demo', script: 'file:///unused.mjs', plan: async () => { plans++; return [{ key: 'planned', payload: null }]; },
    continuation: () => { continuations++; return undefined; } });
  scheduler.start();
  await delay(80);
  assert.deepEqual([plans, scheduler.status().running, scheduler.status().periodic, scheduler.status().nextPlanAt], [0, false, false, null]);
  assert.equal(scheduler.submit('demo', { key: 'asked', payload: null }), 'queued');
  await scheduler.whenIdle();
  await tick();
  assert.deepEqual([ran, plans, continuations], [['asked'], 0, 0]);
  await scheduler.stop();

  // The factory every edition uses reads the switch of its own process.
  const fromEnvironment = async value => withSwitch(value, async () => {
    const created = createPdfitTaskScheduler({ intervalMs: 3_600_000, initialDelayMs: 3_600_000 });
    created.start();
    const { running, periodic } = created.status();
    await created.stop();
    return [running, periodic];
  });
  assert.deepEqual([await fromEnvironment(undefined), await fromEnvironment('off')], [[true, true], [false, false]]);
});

test('the registration backlog is drained only by a process that plans', async () => {
  const reads = { count: 0 };
  const store = { next: async () => { reads.count++; return undefined; }, claim: async () => true, finish: async () => {} };
  const scan = { runRegistration: async () => {} };
  await withSwitch('off', async () => {
    const scans = createRegistrationScans(store, scan, () => {});
    scans.wake();
    await tick();
    assert.deepEqual([reads.count, scans.active()], [0, false]);
  });
  await withSwitch(undefined, async () => {
    const scans = createRegistrationScans(store, scan, () => {});
    scans.wake();
    await tick();
    await tick();
    assert.equal(reads.count, 1);
  });
});

test('a process that does not plan stores a study batch and leaves its work alone', async () => {
  const running = { id: 'b1', status: 'running', books: [{ stage: 'ocr' }, { stage: 'comic' }] };
  const mount = async () => {
    const submitted = [];
    const activity = [];
    const scheduler = { register() {}, start() {}, status: () => ({ types: [] }), submit: type => { submitted.push(type); return 'queued'; } };
    createStudyBatchRouter({
      store: { batchPool: { query: async () => ({ rows: [{ body: running }] }) } },
      education: { library: { list: async () => [] } }, onBatchActivity: active => activity.push(active),
    }, {}, {}, {}, scheduler);
    await tick();
    await tick();
    return { submitted, activity };
  };
  assert.deepEqual(await withSwitch('off', mount), { submitted: [], activity: [false] });
  assert.deepEqual(await withSwitch(undefined, mount), { submitted: ['study-batch-prepare', 'study-batch-comic'], activity: [true] });
});

test('dev.env keeps UNC paths and the launcher refuses unsafe settings', () => {
  const root = path.resolve('dev-root');
  const values = parseEnvFile(['\uFEFF# comment', 'BOOKS_ROOT=\\\\192.168.0.13\\usbshare1\\이북', 'BOOKS_ROOT_NAME = "이북"', '', 'PGPORT=15432'].join('\r\n'));
  assert.deepEqual(values, { BOOKS_ROOT: '\\\\192.168.0.13\\usbshare1\\이북', BOOKS_ROOT_NAME: '이북', PGPORT: '15432' });
  assert.throws(() => parseEnvFile('not a setting'), /Unreadable line/);

  const safe = { ...parseEnvFile(devEnvTemplate(root)), BOOKS_ROOT: '\\\\nas\\share\\books', PGHOST: '192.168.0.31', PGPORT: '15432' };
  assert.deepEqual(devEnvironmentProblems(safe, root), []);
  assert.equal(devEnvironmentProblems(parseEnvFile(devEnvTemplate(root)), root).length, 3, 'the untouched template names its three empty settings');
  const refused = (change, pattern) => assert.match(devEnvironmentProblems({ ...safe, ...change }, root).join('\n'), pattern);
  refused({ PDFIT_BACKGROUND_TASKS: 'on' }, /PDFIT_BACKGROUND_TASKS=off is required/);
  refused({ PDFIT_BACKGROUND_TASKS: undefined }, /PDFIT_BACKGROUND_TASKS=off is required/);
  refused({ PDFIT_MAINTENANCE_PORT: '15204' }, /PDFIT_MAINTENANCE_PORT belongs/);
  refused({ PDFIT_POSTGRES_ADMIN_PASSWORD_FILE: 'C:\\secret.txt' }, /PDFIT_POSTGRES_ADMIN_PASSWORD_FILE belongs/);
  refused({ PDFIT_COMICAI_API_TOKEN: 'x' }, /PDFIT_COMICAI_API_TOKEN/);
  refused({ PDFIT_GENERATED_ROOT: path.resolve('elsewhere') }, /PDFIT_GENERATED_ROOT must be a folder inside/);
  refused({ PDFIT_ACCOUNT_DATA: root }, /PDFIT_ACCOUNT_DATA must be a folder inside/);
  refused({ SERVER_PORT: '15203' }, /SERVER_PORT must be 15293/);
  refused({ PDFIT_AUTH_ORIGIN: 'https://pdfit.example' }, /PDFIT_AUTH_ORIGIN must be/);
  assert.deepEqual(devEnvironmentProblems({ ...safe, PGHOST: '127.0.0.1', PDFIT_BACKGROUND_TASKS: 'on' }, root), [],
    'a database on this PC may run background tasks');

  const env = devEnvironment(safe, { PATH: 'p', PDFIT_COMICAI_API_TOKEN: 'leak', PGPASSWORD: 'leak', PDFIT_MAINTENANCE_PORT: '15204', SERVER_PORT: '15203' }, root);
  assert.deepEqual([env.PATH, env.PDFIT_COMICAI_API_TOKEN, env.PGPASSWORD, env.PDFIT_MAINTENANCE_PORT], ['p', undefined, undefined, undefined]);
  assert.deepEqual([env.SERVER_PORT, env.PDFIT_STANDALONE_PORT, env.PDFIT_LISTEN_HOST, env.PDFIT_AUTH_ORIGIN], ['15293', '15293', '127.0.0.1', DEV_ORIGIN]);
  const config = accountRuntimeConfig(env);
  assert.deepEqual([config.port, config.baseURL, config.listenHost, config.remoteDatabase, config.maintenancePort, config.generatedRoot],
    [15293, DEV_ORIGIN, '127.0.0.1', true, undefined, path.join(root, 'generated')]);
});
