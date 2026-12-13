import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fitPreviewBalloonText } from '../src/front/components/study-comic/previewBalloonTextFit.ts';

const scaleKey = '--comic-preview-text-scale';
const original = '네가 준 한 줄은 후보야. 내가 조건을 달아야 비로소 검증된 경로지.';

function layout(width, height, preferred, textContent = original) {
  const state = { width, height, preferred, minimum: 0, advance: 1, glyphHeight: 1.12 };
  const values = new Map();
  const style = {
    get fontSize() { return values.get('font-size'); },
    set fontSize(value) { values.set('font-size', value); },
    setProperty(name, value) { values.set(name, value); },
    removeProperty(name) { values.delete(name); },
  };
  const bounds = (width, height) => ({ width, height, left: 210 - width / 2, right: 210 + width / 2,
    top: 110 - height / 2, bottom: 110 + height / 2 });
  const fontSize = () => Math.max(state.minimum, Number.parseFloat(style.fontSize ?? state.preferred));
  const scale = () => Number(values.get(scaleKey) ?? 1);
  const glyphs = () => {
    const advance = fontSize() * state.advance;
    const columns = Math.max(1, Math.floor(state.width / advance));
    const count = [...textContent].length;
    return bounds(Math.min(columns, count) * advance * scale(), Math.ceil(count / columns) * fontSize() * state.glyphHeight * scale());
  };
  const area = { getBoundingClientRect: () => bounds(state.width, state.height) };
  const text = { textContent, style, getBoundingClientRect: () => bounds(state.width * scale(), glyphs().height), ownerDocument: {
    defaultView: { getComputedStyle: () => ({ fontSize: `${fontSize()}px` }) },
    createRange: () => ({ selectNodeContents: () => {}, getBoundingClientRect: glyphs }),
  } };
  return { state, area, text, glyphs, style, fontSize, scale };
}

function verify(fixture) {
  const { area, text, glyphs } = fixture;
  fitPreviewBalloonText(area, text);
  const safe = area.getBoundingClientRect();
  const actual = glyphs();
  assert.ok(actual.width <= safe.width + 0.01);
  assert.ok(actual.height <= safe.height + 0.01);
}

it('fits the full Korean preview in a narrow slot when the preferred text height would clip', () => {
  const fixture = layout(230 * 0.68, 95 * 0.68, 20);
  assert.ok(fixture.glyphs().height > fixture.state.height);
  verify(fixture);
  assert.ok(fixture.fontSize() < 20);
  assert.equal(fixture.text.textContent, original);
});

it('measures the current area, reflows a wide font, and restores the preferred size on expansion', () => {
  const fixture = layout(350, 150, 20, '1234567890.987654321 − 0.015');
  verify(fixture);
  assert.equal(fixture.style.fontSize, undefined);
  Object.assign(fixture.state, { width: 68, height: 18, preferred: 10, advance: 1.45, glyphHeight: 1.4 });
  verify(fixture);
  assert.ok(fixture.fontSize() < 10);
  Object.assign(fixture.state, { width: 350, height: 150, preferred: 20 });
  verify(fixture);
  assert.equal(fixture.style.fontSize, undefined);
});

it('keeps the full preview visible when a browser minimum font is larger than the area', () => {
  const fixture = layout(18, 8, 6, '123.4 − 0.02');
  fixture.state.minimum = 11;
  verify(fixture);
  assert.ok(fixture.scale() < 1);
});
