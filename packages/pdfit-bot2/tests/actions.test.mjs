import assert from 'node:assert/strict';
import test from 'node:test';
import { actionCatalog, actionFor, validateActionArgs } from '../dist/common/actions.js';
import { alignOutlineRows, executeBrowserAction } from '../dist/front/actions.js';

const tabId = '11111111-1111-4111-8111-111111111111';
const commandId = '22222222-2222-4222-8222-222222222222';
const book = { folder: 'Science', filename: 'Test.pdf' };
const context = { tabId, surface: 'viewer', book, page: 2, pageCount: 100, revision: 'r1', viewer: { access: 'local' } };
const signal = new AbortController().signal;
const command = (action, args = {}) => ({ id: commandId, action, args, kind: actionFor(action).kind, label: actionFor(action).label });

test('catalog action ids are unique and contract validation accepts only declared inputs', () => {
  assert.equal(new Set(actionCatalog.map(action => action.id)).size, actionCatalog.length);
  assert.equal(validateActionArgs(actionFor('library.rename_book'), { folder: 'Science', filename: 'old.pdf', newName: 'new.pdf' }), true);
  assert.equal(validateActionArgs(actionFor('library.upload_pdf'), { folder: 'Science', attachment: 1 }), true);
  assert.equal(validateActionArgs(actionFor('library.upload_pdf'), { folder: 'Science', attachment: 1, base64: 'generated' }), false);
  assert.equal(validateActionArgs(actionFor('library.rename_book'), { newName: 'other.txt' }), false);
  assert.equal(validateActionArgs(actionFor('settings.server_edit'), { id: 1, expectedVersion: 'v1', headers: { Authorization: 'secret' } }), false);
  assert.equal(validateActionArgs(actionFor('viewer.edit_pdf'), { page: 3, operation: 'replace', attachment: 2 }), true);
  assert.equal(validateActionArgs(actionFor('viewer.edit_pdf'), { page: 3, operation: 'replace', imageBase64: 'not-reader-input' }), false);
  assert.equal(validateActionArgs(actionFor('ocr.read'), { page: 0 }), false);
  assert.equal(validateActionArgs(actionFor('outline.save'), { entries: [{ key: '0', title: 'Chapter', depth: 0, page: null }] }), true);
  assert.equal(validateActionArgs(actionFor('outline.save'), { entries: [{ key: '0', title: 'Chapter', depth: 0, page: '3' }] }), false);
});

test('outline matcher fills only unique exact saved OCR evidence and keeps existing links', () => {
  const rows = [
    { key: '0', title: 'Linked introduction', depth: 0, page: 4 },
    { key: '1', title: 'Agent design', depth: 0, page: null },
    { key: '2', title: 'Ambiguous topic', depth: 0, page: null },
    { key: '3', title: 'Missing evidence', depth: 0, page: null },
    { key: '4', title: 'Later chapter', depth: 0, page: 20 },
  ];
  const pages = [
    { page: 2, text: 'Table of Contents\nAgent design\nAmbiguous topic\nMissing evidence' },
    { page: 7, text: 'Agent\ndesign\nDetailed explanation.' },
    { page: 8, text: 'Ambiguous topic' },
    { page: 9, text: 'Ambiguous topic' },
    { page: 25, text: 'Missing evidence' },
  ];
  assert.deepEqual(alignOutlineRows(rows, pages).map(row => row.page), [4, 7, null, null, 20]);
  assert.equal(rows[1].page, null);
});

test('browser executor protects stale revisions, denies an unapproved delete, and reports jobs pending', async () => {
  const original = globalThis.window;
  const requests = [];
  let confirmed = false;
  globalThis.window = {
    confirm: () => confirmed,
    dispatchEvent: () => true,
    fetch: async (path, options) => {
      requests.push({ path, options });
      return Response.json({ job: { id: 'scan1', status: 'running' } }, { status: 202 });
    },
  };
  try {
    const stale = { snapshot: () => ({ ...context, revision: 'r2' }), execute: async () => true };
    assert.equal((await executeBrowserAction(command('ocr.scan_document', { startPage: 1 }), context, stale, signal)).status, 'failed');
    const host = { snapshot: () => context, execute: async () => true };
    const denied = await executeBrowserAction(command('library.delete_book'), context, host, signal);
    assert.equal(denied.status, 'failed');
    assert.match(denied.message, /declined/);
    assert.equal(requests.length, 0);
    const job = await executeBrowserAction(command('ocr.scan_document', { startPage: 1 }), context, host, signal);
    assert.equal(job.status, 'pending');
    assert.equal(requests[0].path, '/api/ocr/scan');
    assert.equal(requests[0].options.headers.get('X-Pdfit-Page-Revision'), 'r1');
    assert.deepEqual(JSON.parse(requests[0].options.body), { ...book, startPage: 1 });
  } finally { globalThis.window = original; }
});

test('settings and drive projections never return sensitive provider fields', async () => {
  const original = globalThis.window;
  globalThis.window = {
    confirm: () => true,
    fetch: async path => Response.json(path.includes('/api/settings/') ? [{ id: 1, name: 'Model server', url: 'http://secret.invalid/', headers: { Authorization: 'secret' }, connectionVersion: 'v1', mediaCandidates: [{ id: 'tts', name: 'voice', role: 'tts', token: 'secret' }] }] : {
      accounts: [{ id: 'account', name: 'Drive', token: 'secret', resourceKey: 'secret' }], mounts: [],
    }),
  };
  try {
    const host = { snapshot: () => context, execute: async () => true };
    const settings = await executeBrowserAction(command('settings.model_list'), context, host, signal);
    assert.equal(settings.status, 'done');
    assert.deepEqual(settings.data, [{ id: 1, name: 'Model server', connectionVersion: 'v1', mediaCandidates: [{ id: 'tts', name: 'voice', role: 'tts' }] }]);
    const drive = await executeBrowserAction(command('drive.mounts'), context, host, signal);
    assert.deepEqual(drive.data, { accounts: [{ id: 'account', name: 'Drive' }], mounts: [] });
    assert.ok(!JSON.stringify([settings, drive]).includes('secret'));
  } finally { globalThis.window = original; }
});

test('alignment saves the unlinked visible outline even when no stored outline exists', async () => {
  const original = globalThis.window;
  const rows = [{ key: '0', title: 'Agent design', depth: 0, page: null }];
  let stored = null;
  let writes = 0;
  let invalidations = 0;
  globalThis.window = {
    fetch: async (path, options) => {
      if (path.startsWith('/api/outlines/')) {
        if (options.method === 'PUT') { stored = JSON.parse(options.body); writes++; }
        return stored ? Response.json(stored) : Response.json({ error: 'No stored outline.' }, { status: 404 });
      }
      if (path.startsWith('/api/ocr/scan/pages')) return Response.json({ pages: [6], blankPages: [] });
      if (path.startsWith('/api/ocr/page?')) return Response.json({ text: 'Agent design\nUse a workflow.' });
      throw new Error('Unexpected route');
    },
  };
  try {
    const host = {
      snapshot: () => context,
      execute: async action => {
        if (action === 'viewer.outline') return { status: 'ok', source: 'yes24', saved: false, entries: rows, needsLoad: false, pending: null };
        if (action === 'host.invalidate') invalidations++;
      },
    };
    const receipt = await executeBrowserAction(command('outline.align'), context, host, signal);
    assert.equal(receipt.status, 'done');
    assert.equal(receipt.data.matched, 1);
    assert.deepEqual(stored.entries, [{ ...rows[0], page: 7 }]);
    assert.equal(writes, 1);
    assert.equal(invalidations, 1);
  } finally { globalThis.window = original; }
});
