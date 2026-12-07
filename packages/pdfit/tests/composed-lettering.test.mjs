import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { parseComicBalloonRects } from '../dist/common/protocol/study-comic/index.js';
import { composeComicLettering } from '../dist/server/study-comic/composedLettering.js';

const characters = [
  { id: 'c1', name: 'Asuna', persona: 'Explains', appearance: 'white coat' },
  { id: 'c2', name: '키리토', persona: 'Asks', appearance: 'black coat' },
];
const panelWith = (dialogue) => ({ scene: 'At a guild table', lesson: 'Opportunity cost', page: 2, cast: ['c1', 'c2'], dialogue });
const say = (text, speaker = 'c1') => ({ speaker, text });

// Every pixel depends on its position, so cropping, resampling or overpainting changes the bytes.
async function artwork(width, height) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.set([x % 251, y % 241, (x * 7 + y * 13) % 239], (y * width + x) * 3);
  }
  return { pixels, png: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer() };
}

async function decode(png) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height,
    pixel: (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)] };
}

/** Finds the unmodified art inside the composed page and returns its top-left corner. */
function locateArt(page, pixels, width, height) {
  const left = Math.floor((page.width - width) / 2);
  const row = (data, stride, x, y) => data.subarray((y * stride + x) * 3, (y * stride + x + width) * 3);
  for (let top = 0; top + height <= page.height; top++) {
    let y = 0;
    while (y < height && row(page.data, page.width, left, top + y).equals(row(pixels, width, 0, y))) y++;
    if (y === height) return { left, top };
  }
  return null;
}

const pixelRect = (rect, page) => ({ left: rect.x * page.width, top: rect.y * page.height,
  right: (rect.x + rect.width) * page.width, bottom: (rect.y + rect.height) * page.height });

describe('composed comic lettering', () => {
  it('leaves the art unchanged when a panel has no lines', async () => {
    const { png } = await artwork(64, 64);
    assert.deepEqual(await composeComicLettering(png, panelWith([]), characters), { image: null, balloons: [] });
  });

  it('returns one ordered, separate text rect per line outside the intact art for 1 to 4 lines', async () => {
    const { png, pixels } = await artwork(1024, 640);
    const all = [say('첫 번째 대사'), say('Second line', 'c2'), say('Meanwhile…', 'narrator'), say('Last line')];
    for (let count = 1; count <= 4; count++) {
      const result = await composeComicLettering(png, panelWith(all.slice(0, count)), characters);
      assert.ok(parseComicBalloonRects(result.balloons, count), `invalid rects for ${count} lines`);
      const page = await decode(result.image);
      const found = locateArt(page, pixels, 1024, 640);
      assert.ok(found, `art was altered for ${count} lines`);
      result.balloons.forEach((rect, index) => {
        const box = pixelRect(rect, page);
        assert.ok(box.bottom <= found.top || box.top >= found.top + 640, 'text rect covers the art');
        assert.equal(box.bottom <= found.top, index < Math.ceil(count / 2));
        if (index) assert.ok(rect.y >= result.balloons[index - 1].y + result.balloons[index - 1].height);
        assert.ok(rect.width >= 0.5, 'bubbles must not shrink into a grid');
        assert.ok(rect.height * page.height >= 90);
      });
    }
  });

  it('places a recognized speaker on the side measured in the actual drawing', async () => {
    const { png } = await artwork(1024, 512);
    const panel = panelWith([say('여기야!')]);
    const left = await composeComicLettering(png, panel, characters, { c1: 0.14 });
    const right = await composeComicLettering(png, panel, characters, { c1: 0.88 });
    assert.ok(right.balloons[0].x > left.balloons[0].x);
  });

  it('is deterministic', async () => {
    const { png } = await artwork(512, 512);
    const panel = panelWith([say('Same input'), say('same output', 'c2')]);
    assert.deepEqual(await composeComicLettering(png, panel, characters), await composeComicLettering(png, panel, characters));
  });

  it('draws narration as a tinted box and speech as a white bubble', async () => {
    const { png } = await artwork(1024, 512);
    const result = await composeComicLettering(png, panelWith([say('Later that day', 'narrator'), say('Hello')]), characters);
    const page = await decode(result.image);
    const corner = ({ x, y }) => page.pixel(Math.round(x * page.width) + 1, Math.round(y * page.height) + 1);
    assert.deepEqual(corner(result.balloons[0]), [255, 243, 191]);
    assert.deepEqual(corner(result.balloons[1]), [255, 255, 255]);
  });

  // Names are browser text and must never be interpreted as SVG in the compositor.
  it('accepts speaker names holding markup, illegal XML characters or excessive length', async () => {
    const { png, pixels } = await artwork(800, 400);
    for (const name of ['</text></g><x>', '<&>"\'', 'A&B', 'a\u0000\u0001\uD800￾b', 'W'.repeat(500)]) {
      const result = await composeComicLettering(png, panelWith([say('Hi')]), [{ ...characters[0], name }]);
      assert.ok(parseComicBalloonRects(result.balloons, 1));
      assert.ok(locateArt(await decode(result.image), pixels, 800, 400));
    }
  });

  it('grows the page for long and multi-line text', async () => {
    const { png, pixels } = await artwork(1024, 512);
    const short = await composeComicLettering(png, panelWith([say('짧다')]), characters);
    for (const text of ['가'.repeat(300), 'opportunity cost '.repeat(17), 'a\n'.repeat(12) + 'a']) {
      const long = await composeComicLettering(png, panelWith([say(text)]), characters);
      const before = await decode(short.image);
      const after = await decode(long.image);
      assert.ok(after.height > before.height);
      assert.equal(after.width, before.width);
      assert.ok(long.balloons[0].height * after.height >= 400);
      assert.ok(locateArt(after, pixels, 1024, 512));
    }
    const crowded = await composeComicLettering(png, panelWith(Array.from({ length: 4 }, () => say('가'.repeat(300)))), characters);
    assert.ok(parseComicBalloonRects(crowded.balloons, 4));
  });

  it('pads small art to a readable width without enlarging it', async () => {
    const { png, pixels } = await artwork(200, 320);
    const result = await composeComicLettering(png, panelWith([say('Small panel')]), characters);
    const page = await decode(result.image);
    assert.equal(page.width, 768);
    assert.ok(locateArt(page, pixels, 200, 320));
  });
});
