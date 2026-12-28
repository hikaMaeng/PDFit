import assert from 'node:assert/strict';
import test from 'node:test';
import { ocrImage } from '../dist/front/viewer/text-selection/ocrImage.js';

test('changing pages while encoding the old page cancels OCR before worker dispatch', async () => {
  const task = new AbortController();
  let finish;
  const image = ocrImage({ toBlob(callback) { finish = callback; } }, task.signal);
  task.abort();
  finish({ arrayBuffer: () => assert.fail('stale image read') });
  await assert.rejects(image, { name: 'AbortError' });
});

test('OCR receives encoded page bytes only if the page is still active', async () => {
  const task = new AbortController();
  const blob = new Blob([new Uint8Array([1, 2, 3])]);
  const canvas = { toBlob: callback => callback(blob) };
  assert.deepEqual(await ocrImage(canvas, task.signal), new Uint8Array([1, 2, 3]));
  const image = ocrImage({ toBlob: callback => callback({
    async arrayBuffer() { task.abort(); return blob.arrayBuffer(); },
  }) }, task.signal);
  await assert.rejects(image, { name: 'AbortError' });
});
