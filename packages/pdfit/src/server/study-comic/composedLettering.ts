import sharp from 'sharp';
import type { ComicBalloon, ComicPanel, ComicStoryboard } from '../../common/protocol/study-comic/index.js';

// Deterministic lettering for panels whose drawn balloons cannot be located, and for text-free art.
// The art is pasted at its own pixel size between two lettering bands. Only the bubbles, boxes and
// speaker accents are rasterized here. Names and dialogue stay selectable in the reader inside the
// returned rectangles.

// Layout units are pixels of a 1024-wide canvas and scale with the real canvas width.
const DESIGN_WIDTH = 1024;
const MIN_CANVAS_WIDTH = 768;
const MARGIN = 16;
const GAP = 10;
const FRAME = 6;
const STROKE = 5;
const PAD_X = 36;
const PAD_Y = 14;
const FONT = 36;
const LINE_HEIGHT = FONT * 1.4;
const TAIL = 21;
// The reader breaks at word boundaries, so a line is rarely filled to its full width.
const LINE_FILL = 0.85;
const SPEAKER_COLORS = ['#bfe3ff', '#ffd3df', '#d3f2c4', '#e4d6ff', '#ffdfb8'];

const wideGlyph = /[ᄀ-ᇿ⺀-꓏가-힯豈-﫿︰-﹏＀-｠￠-￦\u{1F000}-\u{3FFFF}]/u;

function glyphWidth(glyph: string): number {
  if (wideGlyph.test(glyph)) return 1;
  if (/\s/.test(glyph)) return 0.32;
  return /[A-Z@%&MWmw]/.test(glyph) ? 0.8 : 0.58;
}

const textWidth = (text: string) => Array.from(text).reduce((sum, glyph) => sum + glyphWidth(glyph), 0);

type Line = { text: string; name: string | null; color: string; right: boolean; speakerX?: number };

function speakerLines(panel: ComicPanel, characters: ComicStoryboard['characters'], anchors: Record<string, number>): Line[] {
  const sides = new Map<string, boolean>();
  return panel.dialogue.map(({ speaker, text }) => {
    const index = characters.findIndex(({ id }) => id === speaker);
    // Like the reader, a speaker that is not in the cast is treated as narration.
    if (index < 0) return { text, name: null, color: '#fff3bf', right: false };
    if (!sides.has(speaker)) sides.set(speaker, sides.size % 2 === 1);
    const speakerX = anchors[speaker];
    return { text, name: characters[index]!.name, speakerX,
      color: SPEAKER_COLORS[index % SPEAKER_COLORS.length]!, right: speakerX === undefined ? sides.get(speaker)! : speakerX > 0.5 };
  });
}

/** One full-width row per line, so more lines make a taller page instead of smaller cells. */
function layoutRow(line: Line, tailUp: boolean, top: number, canvasWidth: number, artWidth: number) {
  const scale = canvasWidth / DESIGN_WIDTH;
  const px = (units: number) => Math.round(units * scale);
  const widest = DESIGN_WIDTH - 2 * MARGIN;
  const paragraphs = line.text.split('\n');
  const longest = Math.max(...paragraphs.map(textWidth)) * FONT / LINE_FILL + 2 * PAD_X;
  const width = line.name === null ? widest : Math.min(widest * 0.94, Math.max(widest * 0.66, longest));
  const usable = (width - 2 * PAD_X) * LINE_FILL;
  const rows = paragraphs.reduce((sum, text) => sum + Math.max(1, Math.ceil(textWidth(text) * FONT / usable)), 0);
  const height = Math.min(16, Math.max(2, rows + Number(line.name !== null))) * LINE_HEIGHT + 2 * PAD_Y;

  const bubble = {
    x: line.right ? canvasWidth - px(MARGIN) - px(width) : px(MARGIN),
    y: top + (tailUp && line.name !== null ? px(TAIL) : 0),
    width: px(width),
    height: px(height),
  };
  const text = { x: bubble.x + px(PAD_X), y: bubble.y + px(PAD_Y),
    width: bubble.width - 2 * px(PAD_X), height: bubble.height - 2 * px(PAD_Y) };
  const bottom = bubble.y + bubble.height + (line.name !== null && !tailUp ? px(TAIL) : 0);
  const outline = `stroke="#17191d" stroke-width="${px(STROKE)}" stroke-linejoin="round"`;
  const box = `x="${bubble.x}" y="${bubble.y}" width="${bubble.width}" height="${bubble.height}"`;

  if (line.name === null) {
    return { text, bottom, svg: `<rect ${box} rx="${px(4)}" fill="${line.color}" ${outline}/>` };
  }

  const edge = tailUp ? bubble.y : bubble.y + bubble.height;
  const direction = tailUp ? -1 : 1;
  const base = edge - direction * px(STROKE);
  const actorX = line.speakerX === undefined ? bubble.x + bubble.width * (line.right ? 0.72 : 0.28)
    : (canvasWidth - artWidth) / 2 + line.speakerX * artWidth;
  const tailX = Math.round(Math.max(bubble.x + px(50), Math.min(actorX, bubble.x + bubble.width - px(50))));
  const tip = Math.max(px(2), Math.min(canvasWidth - px(2), Math.max(tailX - px(38), Math.min(actorX, tailX + px(38)))));
  const tail = `<path d="M ${tailX - px(20)} ${base} L ${tip} ${edge + direction * px(TAIL - STROKE)} L ${tailX + px(20)} ${base}" fill="white" ${outline}/>`;

  const radius = Math.round(Math.min(bubble.height * 0.46, bubble.width * 0.12));
  const accent = `<path d="M ${bubble.x + px(18)} ${bubble.y + Math.round(bubble.height * 0.4)} v${Math.round(bubble.height * 0.2)}" stroke="${line.color}" stroke-width="${px(8)}" stroke-linecap="round"/>`;
  return { text, bottom,
    svg: `<rect ${box} rx="${radius}" fill="white" ${outline}/>${tail}${accent}` };
}

export async function composeComicLettering(image: Buffer, panel: ComicPanel,
  characters: ComicStoryboard['characters'], speakerAnchors: Record<string, number> = {}): Promise<{ image: Buffer | null; balloons: ComicBalloon[] }> {
  if (!panel.dialogue.length) return { image: null, balloons: [] };

  const { data: art, info } = await sharp(image, { limitInputPixels: 16_000_000 }).png()
    .toBuffer({ resolveWithObject: true });
  const frame = Math.max(2, Math.round(Math.max(info.width, MIN_CANVAS_WIDTH) * FRAME / DESIGN_WIDTH));
  // Small art is centered on a wider canvas rather than enlarged.
  const canvasWidth = Math.max(MIN_CANVAS_WIDTH, info.width + 2 * frame);
  const scale = canvasWidth / DESIGN_WIDTH;
  const margin = Math.round(MARGIN * scale);
  const gap = Math.round(GAP * scale);

  const lines = speakerLines(panel, characters, speakerAnchors);
  // Reading order runs top to bottom: the first half above the art, the rest below it.
  const above = Math.ceil(lines.length / 2);
  const shapes: string[] = [];
  const regions: Array<{ x: number; y: number; width: number; height: number }> = [];
  let cursor = margin;
  const place = (line: Line, tailUp: boolean) => {
    const row = layoutRow(line, tailUp, cursor, canvasWidth, info.width);
    shapes.push(row.svg);
    regions.push(row.text);
    cursor = row.bottom + gap;
  };

  for (const line of lines.slice(0, above)) place(line, false);
  const artTop = cursor + frame;
  const artLeft = Math.floor((canvasWidth - info.width) / 2);
  // The stroke is centered half a frame outside the art, so it does not paint over any art pixel.
  shapes.push(`<rect x="${artLeft - frame / 2}" y="${artTop - frame / 2}" width="${info.width + frame}" height="${info.height + frame}" fill="none" stroke="#17191d" stroke-width="${frame}"/>`);
  cursor = artTop + info.height + frame + gap;
  for (const line of lines.slice(above)) place(line, true);
  const canvasHeight = cursor - gap + margin;

  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${canvasHeight}">${shapes.join('')}</svg>`);
  const composed = await sharp({ create: { width: canvasWidth, height: canvasHeight, channels: 3, background: '#f4f1ea' } })
    .composite([{ input: overlay, left: 0, top: 0 }, { input: art, left: artLeft, top: artTop }])
    .png().toBuffer();

  return { image: composed, balloons: regions.map(({ x, y, width, height }) => ({
    x: x / canvasWidth, y: y / canvasHeight, width: width / canvasWidth, height: height / canvasHeight })) };
}
