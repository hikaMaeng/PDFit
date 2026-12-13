import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ViewerOpeningModel } from '../dist/front/model/viewerOpening.js';

function preview(page) {
  return new Response(new Uint8Array([0xff, 0xd8]), { headers: {
    'Content-Type': 'image/jpeg',
    'X-Pdfit-Preview-Revision': 'r1',
    'X-Pdfit-Preview-Page': String(page),
    'X-Pdfit-Preview-Page-Count': '100',
    'X-Pdfit-Preview-Width-Points': '612.5',
    'X-Pdfit-Preview-Height-Points': '792',
  } });
}

async function waitFor(check) {
  for (let i = 0; i < 20; i++) {
    if (check()) return;
    await new Promise(setImmediate);
  }
  assert.fail('viewer opening model did not settle');
}

test('retries the starting page once when the server asks to retry', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { page } = JSON.parse(options.body);
    requests.push(page);
    if (requests.length === 1) return new Response(null, {
      status: 503, headers: { 'Retry-After': '0' },
    });
    return preview(page);
  });
  globalThis.Image = class { async decode() {} };
  const opening = new ViewerOpeningModel('/file', 'r1');
  try {
    await opening.start(50, () => assert.fail('unexpected revision conflict'));
    assert.deepEqual(requests, [50, 50]);
    assert.equal(opening.image?.page, 50);
  } finally {
    opening.cancel();
    delete globalThis.Image;
  }
});

test('loads two neighbors per side only after the first image was presented', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { page, revision } = JSON.parse(options.body);
    assert.equal(revision, 'r1');
    requests.push(page);
    return preview(page);
  });
  globalThis.Image = class { async decode() {} };
  const opening = new ViewerOpeningModel('/file?pageEditRevision=r1', 'r1');
  try {
    await opening.start(50, () => assert.fail('unexpected revision conflict'));
    assert.equal(opening.image.widthPoints, 612.5);
    assert.deepEqual(requests, [50]);
    opening.markImagePainted(50);
    await waitFor(() => opening.prefetchedPages.length === 4);
    assert.deepEqual(requests, [50, 51, 49, 52, 48]);
    assert.equal(opening.getImage(49).page, 49);
    assert.equal(opening.getImage(53), undefined);
    opening.navigate(52);
    assert.equal(opening.image.page, 52);
    opening.navigate(79);
    assert.equal(opening.page, 79);
    assert.equal(opening.image.page, 52);
    opening.complete();
    assert.equal(opening.image, undefined);
    assert.equal(opening.getImage(49), undefined);
    assert.equal(opening.locked, false);
    assert.equal(opening.page, 79);
  } finally {
    opening.cancel();
    delete globalThis.Image;
  }
});

test('handoff cancels an in-flight preview and schedules no remaining neighbors', async t => {
  const requests = [];
  let pending;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { page } = JSON.parse(options.body);
    requests.push(page);
    if (page === 50) return preview(page);
    return new Promise(resolve => { pending = { resolve, signal: options.signal }; });
  });
  globalThis.Image = class { async decode() {} };
  const opening = new ViewerOpeningModel('/file', 'r1');
  try {
    await opening.start(50, () => assert.fail('unexpected revision conflict'));
    opening.markImagePainted(50);
    await waitFor(() => !!pending);
    opening.complete();
    assert.equal(pending.signal.aborted, true);
    pending.resolve(preview(51));
    await new Promise(setImmediate);
    assert.deepEqual(requests, [50, 51]);
    assert.equal(opening.image, undefined);
  } finally {
    opening.cancel();
    delete globalThis.Image;
  }
});

test('a spread companion gets the next slot and a transient 503 gets one retry', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { page } = JSON.parse(options.body);
    requests.push(page);
    if (page === 49 && requests.length === 2) return new Response(null, {
      status: 503, headers: { 'Retry-After': '0' },
    });
    return preview(page);
  });
  globalThis.Image = class { async decode() {} };
  const opening = new ViewerOpeningModel('/file', 'r1');
  try {
    await opening.start(50, () => assert.fail('unexpected revision conflict'));
    opening.prioritizeCompanion(49);
    opening.markImagePainted(50);
    await waitFor(() => opening.prefetchedPages.length === 4);
    assert.deepEqual(requests, [50, 49, 49, 51, 52, 48]);
  } finally {
    opening.cancel();
    delete globalThis.Image;
  }
});

test('the full viewer cancels a scheduled retry during a library cooldown', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { page } = JSON.parse(options.body);
    requests.push(page);
    return page === 50 ? preview(page) : new Response(null, { status: 503, headers: { 'Retry-After': '15' } });
  });
  globalThis.Image = class { async decode() {} };
  const opening = new ViewerOpeningModel('/file', 'r1');
  try {
    await opening.start(50, () => assert.fail('unexpected revision conflict'));
    opening.markImagePainted(50);
    await new Promise(setImmediate);
    opening.complete();
    await new Promise(setImmediate);
    assert.deepEqual(requests, [50, 51]);
    assert.equal(opening.locked, false);
  } finally {
    opening.cancel();
    delete globalThis.Image;
  }
});
