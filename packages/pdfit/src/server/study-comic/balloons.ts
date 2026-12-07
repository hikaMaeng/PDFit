import sharp from 'sharp';
import type { ComicBalloon } from '../../common/protocol/study-comic/index.js';

export type LetteredArt = { image: Buffer; balloons: ComicBalloon[] };
type Region = { left: number; right: number; top: number; bottom: number; rows: Map<number, [number, number]> };
const scanSize = 512;

function locateBalloons(rgb: Buffer, width: number, height: number): Region[] {
  const pixels = width * height;
  const white = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const min = Math.min(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!);
    const max = Math.max(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!);
    if (min >= 223 && max - min <= 22) white[i] = 1;
  }

  const regions: Region[] = [];
  const pending = new Int32Array(pixels);
  for (let start = 0; start < pixels; start++) {
    if (!white[start]) continue;
    let head = 0;
    let tail = 1;
    pending[0] = start;
    white[start] = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    while (head < tail) {
      const index = pending[head++]!;
      const x = index % width;
      const y = Math.floor(index / width);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (const neighbor of [x > 0 ? index - 1 : -1, x + 1 < width ? index + 1 : -1, index - width, index + width]) {
        if (!white[neighbor]) continue;
        white[neighbor] = 0;
        pending[tail++] = neighbor;
      }
    }
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    if (minX < 2 || minY < 2 || maxX > width - 3 || maxY > height - 3 ||
        w < width * 0.11 || h < height * 0.055 || w > width * 0.72 || h > height * 0.44 ||
        w / h < 1.08 || w / h > 5 || tail / (w * h) < 0.55) continue;

    const rows = new Map<number, [number, number]>();
    for (let i = 0; i < tail; i++) {
      const index = pending[i]!;
      const y = Math.floor(index / width);
      const x = index % width;
      const limits = rows.get(y);
      if (limits) {
        limits[0] = Math.min(limits[0], x);
        limits[1] = Math.max(limits[1], x);
      } else rows.set(y, [x, x]);
    }
    const span = [...rows].filter(([, [left, right]]) => right - left >= w * 0.58);
    if (span.length < h * 0.52) continue;
    const ys = span.map(([y]) => y);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    const center = Math.floor((top + bottom) / 2);
    const core = span.filter(([y]) => Math.abs(y - center) <= (bottom - top) * 0.28);
    const left = Math.max(...core.map(([, limits]) => limits[0]));
    const right = Math.min(...core.map(([, limits]) => limits[1]));
    if (right - left < w * 0.55) continue;

    // A white patch on a face, page or garment is not a balloon. Look for its ink outline
    // on both sides of the widest part, outside of the connected white pixels.
    let outline = 0;
    for (const [y, [a, b]] of core) {
      for (const [edge, step] of [[a, -1], [b, 1]] as const) {
        for (let offset = 1; offset <= 4; offset++) {
          const index = (y * width + edge + step * offset) * 3;
          if (index >= 0 && index + 2 < rgb.length && Math.max(rgb[index]!, rgb[index + 1]!, rgb[index + 2]!) < 150) {
            outline++;
            break;
          }
        }
      }
    }
    if (outline < core.length * 1.18) continue;
    regions.push({ left, right, top, bottom, rows });
  }
  return regions;
}

export async function prepareComicLettering(image: Buffer, expected: number): Promise<LetteredArt | null> {
  const { data, info } = await sharp(image).resize(scanSize, scanSize, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: 'white' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const regions = locateBalloons(data, width, height);
  if (regions.length !== expected) return null;

  // Form rows before sorting left-to-right so slightly staggered balloons keep their order.
  const ordered: Region[] = [];
  for (const region of regions.sort((a, b) => a.top - b.top)) {
    const sameRow = ordered.findIndex((other) =>
      Math.abs(other.top - region.top) <= Math.min(other.bottom - other.top, region.bottom - region.top) * 0.45 &&
      other.left > region.left);
    if (sameRow < 0) ordered.push(region);
    else ordered.splice(sameRow, 0, region);
  }

  const mask = Buffer.alloc(width * height * 4);
  const balloons = ordered.map(({ left, right, top, bottom, rows }) => {
    // Whiten only the interior between each row's white edges. Ink contours and tails remain.
    for (const [row, [min, max]] of rows) {
      if (row < top || row > bottom) continue;
      for (let column = min + 3; column <= max - 3; column++) {
        const index = (row * width + column) * 4;
        mask.fill(255, index, index + 4);
      }
    }
    const w = right - left;
    const h = bottom - top;
    return {
      x: (left + 0.06 * w) / width, y: (top + 0.20 * h) / height,
      width: 0.88 * w / width, height: 0.60 * h / height,
    };
  });
  const original = sharp(image);
  const size = await original.metadata();
  const overlay = await sharp(mask, { raw: { width, height, channels: 4 } })
    .resize(size.width!, size.height!, { fit: 'fill', kernel: 'nearest' }).png().toBuffer();
  return { image: await original.composite([{ input: overlay }]).png().toBuffer(), balloons };
}
