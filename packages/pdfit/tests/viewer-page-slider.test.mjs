import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageSliderScale, sliderGeometry, sliderIcons } from '../dist/front/components/ViewerToolbar/pageSliderScale.js';
import { spreadLeadPage } from '../dist/front/viewer/spreadPairing.js';

test('single-page slider maps page numbers directly, including both ends', () => {
  const scale = pageSliderScale(undefined);
  for (const page of [1, 2, 257, 460]) {
    assert.equal(scale.position(page), page);
    assert.equal(scale.page(page), page);
  }
});

for (const cover of ['alone', 'paired']) {
  test(`each slider step selects one spread with the cover ${cover}`, () => {
    const scale = pageSliderScale(cover === 'alone');
    for (const count of [1, 2, 3, 459, 460]) {
      const rows = new Set();
      for (let page = 1; page <= count; page++) {
        const lead = spreadLeadPage(page, count, cover);
        rows.add(lead);
        assert.equal(scale.page(scale.position(page)), lead);
      }
      assert.equal(scale.position(count), rows.size);
      assert.deepEqual(Array.from({ length: rows.size }, (_, i) => scale.page(i + 1)), [...rows]);
    }
  });
}

test('scan segments fill the rail and split each spread including a separate cover and a lone last page', () => {
  for (const cover of [undefined, false, true]) {
    for (const count of [1, 2, 3, 4, 5, 460]) {
      const { start, anchor } = sliderGeometry(count, cover);
      const scale = pageSliderScale(cover);
      assert.equal(start(1), 0);
      assert.equal(start(count + 1), 1);
      for (let page = 1; page <= count; page++) {
        assert.ok(start(page) < start(page + 1));
        assert.equal(anchor(page), (scale.position(page) - 1) / Math.max(1, scale.position(count) - 1));
        if (page > 1 && anchor(page) === anchor(page - 1)) {
          assert.equal(start(page), (start(page - 1) + start(page + 1)) / 2);
        }
      }
    }
  }
  assert.deepEqual([1, 2, 3, 4, 5].map(sliderGeometry(4, true).start), [0, 0.25, 0.5, 0.75, 1]);
});

test('icons alternate in page order across kinds, including two consecutive clips and ties', () => {
  const icons = sliderIcons({ clip: new Set([3, 1, 0]), sticker: new Set([6, 3]),
    comment: new Set([4]), annotation: new Set([5]) }, 5, undefined, 100);
  assert.deepEqual(icons.map(i => [i.kind, i.above, i.target]), [
    ['clip', true, 0], ['clip', false, 50], ['sticker', true, 50], ['comment', false, 75], ['annotation', true, 100],
  ]);
});

test('same-stop neighbours move independently of their leaders at both ends and after resizing', () => {
  for (const width of [80, 320, 1250]) {
    const pages = new Set([1, 6]);
    const icons = sliderIcons({ clip: pages, sticker: pages, comment: pages, annotation: pages }, 6, false, width);
    assert.deepEqual(icons.map(i => i.target), [0, 0, 0, 0, width, width, width, width]);
    assert.deepEqual(icons.map(i => i.x), [0, 0, 10, 10, width - 10, width - 10, width, width]);
  }
});
