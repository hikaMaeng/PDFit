import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarginNote, dragNote, edgeGap, isMarginNote, nextOrder, noteBox } from '../dist/front/annotation/marginNote.js';
import { reduceAnnotationHistory } from '../dist/front/annotation/history.js';

const create = (notes = [], side = 'right', height = 252, page = 0) => createMarginNote('book', page, side, height, notes);

test('cascade uses the creation slot even after a drag, mirrors each side and wraps on the exact bottom', () => {
  const notes = [];
  for (const side of ['right', 'left']) {
    for (const [x, y] of [[32, 0], [32, 26], [32, 52], [58, 0], [58, 26]]) {
      const note = create(notes, side);
      assert.equal(note.geometry.margin.order, notes.length + 1);
      assert.deepEqual(noteBox(note.geometry, 252), { x, y, width: 280, height: 200 });
      note.geometry = dragNote(note.geometry, 252, 'move', 80, 30);
      notes.push(note);
    }
  }
  assert.equal(create(notes, 'right', 252, 1).geometry.margin.slot, 0);
  notes.splice(1, 1);
  assert.equal(create(notes).geometry.margin.slot, 5);
  assert.equal(nextOrder(notes), 11);
});

test('movement clamps at the paper and both vertical edges, without an outward limit', () => {
  for (const [side, sign] of [['right', 1], ['left', -1]]) {
    const { geometry } = create([], side);
    const far = dragNote(geometry, 252, 'move', sign * 9000, 777);
    assert.equal(far.x, edgeGap + 9000);
    assert.equal(noteBox(far, 252).y, 52);
    assert.deepEqual(dragNote(far, 252, 'move', -sign * 10000, -900), geometry);
  }
});

test('zoom follows the page, preserves size and restores the anchor after shrinking', () => {
  const first = create();
  const second = create([first]);
  const afterZoom = create([first, second], 'right', 504);
  assert.equal(noteBox(afterZoom.geometry, 504).y, 78);
  const moved = dragNote(create().geometry, 1000, 'move', 101, 300);
  assert.deepEqual(noteBox(moved, 2000), { x: 133, y: 600, width: 280, height: 200 });
  assert.deepEqual(noteBox(moved, 250), { x: 133, y: 50, width: 280, height: 200 });
  assert.equal(noteBox(moved, 1000).y, 300);
  const tiny = create([], 'left', 150);
  assert.equal(tiny.geometry.height, 150);
  assert.equal(create([tiny], 'left', 150).geometry.x, 58);
});

test('bottom-right resize keeps the left edge still and respects the minimum size and page bottom', () => {
  const right = dragNote(create().geometry, 252, 'resize', 80, 300);
  assert.deepEqual([right.width, right.height, right.x], [360, 252, edgeGap]);
  const left = dragNote(create([], 'left').geometry, 252, 'move', -100, 30);
  const wide = dragNote(create([], 'left').geometry, 252, 'resize', 45, 0);
  assert.deepEqual([wide.width, wide.x], [325, edgeGap]);
  const resized = dragNote(left, 252, 'resize', 70, 100);
  assert.equal(resized.x + resized.width, left.x + left.width);
  assert.equal(resized.height, 222);
  const small = dragNote(left, 252, 'resize', -500, -500);
  assert.deepEqual([small.width, small.height], [168, 104]);
});

test('notes survive JSON and deletion undo alongside ordinary text', () => {
  const note = create();
  note.geometry.margin.title = 'first';
  note.geometry.text = 'test';
  const normal = create();
  delete normal.geometry.margin;
  const items = JSON.parse(JSON.stringify([note, normal]));
  assert.deepEqual(items.filter(isMarginNote), [note]);
  const removed = reduceAnnotationHistory({ past: [], present: items, future: [] }, { type: 'commit', annotations: [normal] });
  assert.deepEqual(reduceAnnotationHistory(removed, { type: 'undo' }).present, items);
});
