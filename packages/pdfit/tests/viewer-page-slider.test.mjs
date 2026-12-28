import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageSliderScale } from '../dist/front/components/ViewerToolbar/pageSliderScale.js';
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
