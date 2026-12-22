import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineModel } from '../dist/front/viewer/outlineModel.js';
import { outlineMissCache } from '../dist/front/viewer/outlineMissCache.js';
import { readBookstoreOutline } from '../dist/common/outlines/bookstoreOutline.js';

test('404 pages of progress update the log without invalidating the 180-row preview', async () => {
  let updates = 0;
  let explicit = false;
  const entries = Array.from({ length: 180 }, (_, i) => ({ title: 'Section ' + i, depth: 0, page: null, key: String(i) }));
  const preview = { status: 'ok', source: 'yes24', entries };
  const model = new OutlineModel(async (_signal, observer, _rows, force) => {
    explicit = force;
    observer.stage({ stage: 'match', status: 'running' });
    observer.preview(preview);
    const start = model.getVersion();
    for (let n = 8; n <= 408; n += 8) {
      observer.stage({ stage: 'match', status: 'running', pages: { checked: Math.min(n, 404), total: 404 } });
    }
    observer.stage({ stage: 'match', status: 'empty' });
    assert.equal(model.getVersion(), start);
    return preview;
  });
  model.progress.subscribe(() => { updates++; });
  await model.load();
  assert.equal(model.result.status, 'ok');
  assert.equal(model.visibleOutline.entries.length, 180);
  assert.equal(model.progress.steps.get('match').status, 'empty');
  assert.ok(updates >= 53);
  await model.regenerate();
  assert.equal(explicit, true);
});

test('only completed empty matches are reused for identical document and catalog versions', async t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
  } });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });
  let reads = 0;
  let fail = true;
  const source = {
    numPages: 404,
    async getPageLabels() { return null; },
    async getPage(n) {
      reads++;
      if (fail && n === 50) throw new Error('transient');
      return { getViewport: () => ({}), getTextContent: async () => ({ items: [] }) };
    },
  };
  let contents = Array.from({ length: 180 }, (_, i) => 'Chapter ' + (i + 1) + ' Example headings').join('\n');
  async function read(revision) {
    reads = 0;
    const miss = outlineMissCache('/private.pdf?pageEditRevision=' + revision);
    const entries = await readBookstoreOutline(source, async () => ({ title: 'Test', contents }), undefined, undefined, miss);
    assert.equal(entries.length, 180);
    assert.equal(entries.every(entry => entry.page === null), true);
    return reads;
  }
  assert.equal(outlineMissCache('/private.pdf'), undefined);
  assert.equal(await read('a'), 404);
  fail = false;
  assert.equal(await read('a'), 404);
  const repeated = await read('a');
  assert.equal(repeated, 5);
  assert.equal(await read('b'), 404);
  contents = contents.replace('Example', 'Other');
  assert.equal(await read('b'), 404);
  assert.doesNotMatch([...data.values()].join(''), /private|Chapter/);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 3_600_001);
  assert.equal(await read('b'), 404);
});
