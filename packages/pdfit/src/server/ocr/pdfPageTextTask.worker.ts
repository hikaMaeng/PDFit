/**
 * Page text task script (standard task contract, see ../tasks/taskProtocol.ts).
 *
 * Reads one page's PDF text layer with PDF.js, optionally only the items whose centre
 * lies inside a rectangle given in PDF page points with a top-left origin (the clip
 * bookmark coordinate space). When `render` is set and the area has no text, or only a
 * hidden OCR layer that fails the quality check (textLayerQuality.ts), it also renders
 * the area to a JPEG for the vision model. A visible (digital) text layer is always
 * trusted, so digital PDFs never pay for rendering.
 */
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineTask } from '../tasks/taskProtocol.js';
import { garbleSignals, isUntrustedTextLayer, type GarbleSignals } from './textLayerQuality.js';
import { withPdfFileRanges } from './pdfFileRanges.js';
import { readPdfOutline, type PdfOutlineResult } from '../../common/outlines/pdfOutline.js';
import type { OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';
import { bookTitleFromFilename, createYes24PublicBookLookup } from '../services/tagSuggestion.js';

export interface PageTextRect { x: number; y: number; width: number; height: number }

export interface PageTextTaskPayload {
  sourcePath: string;
  /** 0-based page index, or null to read only the document's page count. */
  pageIndex: number | null;
  inspectDocument?: true;
  outline?: { filename: string } | { rows: OutlineTextRow[] };
  /** Area in PDF points, top-left origin. Omit for the whole page. */
  rect?: PageTextRect;
  normalizedRect?: PageTextRect;
  /** Render the area when it has no trusted text: target width in pixels (at most 4x the PDF size). */
  render?: { width: number; quality: number; fullPageImage?: true; skipEmptyPage?: true };
}

export interface PageTextTaskResult {
  text: string;
  /** Text items on the page, and how many fell inside the area. */
  itemCount: number;
  matchedItems: number;
  pageCount: number;
  pageWidth: number;
  pageHeight: number;
  /** `hidden`: the page draws its text invisibly (rendering mode 3), an OCR layer over a scan. */
  textLayer: 'visible' | 'hidden' | 'none';
  /** OCR-error signals of `text`; 0 for an empty area. */
  garble: GarbleSignals;
  /** A hidden layer whose text fails the quality check: prefer the vision model. */
  untrusted: boolean;
  /** The whole page has neither extracted text nor drawing operators. */
  emptyPage?: true;
  /** Present when `render` was requested and the area had no text or untrusted text. */
  image?: { jpegBase64: string; width: number; height: number };
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
interface EncodableCanvas { width: number; height: number; encode(format: 'jpeg', quality: number): Promise<Buffer> }
interface PositionedItem { str: string; x: number; top: number; baseline: number; width: number; height: number; hasEOL: boolean }

const require = createRequire(import.meta.url);
// Same loading as the thumbnail worker: once per worker thread.
let pdfJs: Promise<{ api: PdfJs; assetUrl: (directory: string) => string }> | undefined;
function loadPdfJs() {
  pdfJs ??= (async () => {
    const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const api: PdfJs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    return { api, assetUrl: (directory: string) => pathToFileURL(path.join(root, directory) + path.sep).href };
  })();
  return pdfJs;
}

/** Text-layer characters that carry content (not whitespace). */
export function meaningfulLength(text: string): number {
  return text.replace(/\s+/g, '').length;
}

/**
 * Joins positioned text items into lines: a new line when an item ends a line or its
 * baseline moves by more than half its height, a space when the horizontal gap on a
 * line exceeds 15% of the height (so per-glyph CJK items stay joined).
 */
export function joinTextItems(items: PositionedItem[]): string {
  const lines: string[] = [];
  let line = '';
  let previous: PositionedItem | null = null;
  for (const item of items) {
    if (previous) {
      const height = Math.max(previous.height, item.height, 1);
      const newLine = previous.hasEOL || Math.abs(item.baseline - previous.baseline) > height * 0.5;
      if (newLine) {
        lines.push(line);
        line = '';
      } else {
        const gap = item.x - (previous.x + previous.width);
        if (gap > height * 0.15 && !line.endsWith(' ') && !item.str.startsWith(' ')) line += ' ';
      }
    }
    line += item.str;
    previous = item;
  }
  if (line || previous) lines.push(line);
  return lines.map((value) => value.replace(/[ \t]+/g, ' ').trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

type PdfPageContent = 'visible-text' | 'hidden-text-and-image' | 'hidden-text' | 'image-without-text' | 'no-text-or-image';
export type PdfInspection = {
  pageCount: number;
  firstPage: { widthPoints: number; heightPoints: number };
  sampledPages: { page: number; content: PdfPageContent }[];
};

async function inspectDocument(document: Awaited<ReturnType<PdfJs['getDocument']>['promise']>, api: PdfJs): Promise<PdfInspection> {
  const count = Math.min(5, document.numPages);
  const first = (await document.getPage(1)).getViewport({ scale: 1 });
  const sampledPages: PdfInspection['sampledPages'] = [];
  for (let index = 0; index < count; index++) {
    const number = 1 + Math.round(index * (document.numPages - 1) / Math.max(1, count - 1));
    const page = await document.getPage(number);
    const text = await page.getTextContent();
    const hasText = text.items.some((item) => 'str' in item && item.str.trim());
    const operators = await page.getOperatorList();
    const modes: number[] = [];
    let mode = 0;
    let visibleText = false;
    let image = false;
    for (const [index, operation] of operators.fnArray.entries()) {
      if (operation === api.OPS.save) modes.push(mode);
      if (operation === api.OPS.restore) mode = modes.pop() ?? 0;
      if (operation === api.OPS.setTextRenderingMode) mode = Number(operators.argsArray[index]?.[0]);
      if (operation === api.OPS.showText && mode !== 3 && mode !== 7) visibleText = true;
      if (operation === api.OPS.paintImageXObject || operation === api.OPS.paintImageXObjectRepeat ||
        operation === api.OPS.paintInlineImageXObject || operation === api.OPS.paintInlineImageXObjectGroup) image = true;
    }
    const content = hasText ? (visibleText ? 'visible-text' : image ? 'hidden-text-and-image' : 'hidden-text')
      : image ? 'image-without-text' : 'no-text-or-image';
    sampledPages.push({ page: number, content });
    page.cleanup();
  }
  return { pageCount: document.numPages, firstPage: { widthPoints: first.width, heightPoints: first.height }, sampledPages };
}

export type PageTextWorkerResult = PageTextTaskResult | PdfInspection | { pageCount: number; outline?: PdfOutlineResult };

async function readOutline(document: Awaited<ReturnType<PdfJs['getDocument']>['promise']>, input: NonNullable<PageTextTaskPayload['outline']>) {
  const signal = AbortSignal.timeout(30_000);
  if ('rows' in input) return readPdfOutline(document, undefined, signal, undefined, input.rows);
  const title = bookTitleFromFilename(input.filename);
  const lookup = createYes24PublicBookLookup((url, options) => fetch(url, {
    ...options, signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
  }));
  return readPdfOutline(document, async (isbn) => {
    if (!title || title.length > 250) return null;
    const book = await lookup(title, { isbn }).catch(() => null);
    return book?.tableOfContents ? { title: book.matchedTitle, contents: book.tableOfContents } : null;
  }, signal);
}

export default defineTask<PageTextTaskPayload, PageTextWorkerResult>({
  async run(payload) {
    const { api, assetUrl } = await loadPdfJs();
    const options = {
      disableAutoFetch: true,
      disableStream: true,
      rangeChunkSize: 256 * 1024,
      cMapUrl: assetUrl('cmaps'),
      standardFontDataUrl: assetUrl('standard_fonts'),
      wasmUrl: assetUrl('wasm'),
      iccUrl: assetUrl('iccs'),
      verbosity: 0,
    };
    const readPage = async (document: Awaited<ReturnType<PdfJs['getDocument']>['promise']>): Promise<PageTextWorkerResult> => {
      if (payload.outline) return { pageCount: document.numPages, outline: await readOutline(document, payload.outline) };
      if (payload.inspectDocument) return await inspectDocument(document, api);
      if (payload.pageIndex === null) return { pageCount: document.numPages };
      if (!Number.isInteger(payload.pageIndex) || payload.pageIndex < 0 || payload.pageIndex >= document.numPages) {
        throw new Error(`Page ${payload.pageIndex + 1} is outside 1..${document.numPages}.`);
      }
      const page = await document.getPage(payload.pageIndex + 1);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const region = payload.normalizedRect;
      const rect = region ? { x: viewport.width * region.x, y: viewport.height * region.y,
        width: viewport.width * region.width, height: viewport.height * region.height } : payload.rect;
      const positioned: PositionedItem[] = [];
      let itemCount = 0;
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        itemCount += 1;
        const [a, b, c, d, e, f] = api.Util.transform(viewport.transform, raw.transform) as number[];
        const height = Math.hypot(c, d) || raw.height || 1;
        const item: PositionedItem = { str: raw.str, x: e, baseline: f, top: f - height, width: raw.width, height, hasEOL: raw.hasEOL };
        if (rect) {
          const baselineLength = Math.hypot(a, b) || 1;
          const centreX = e + a / baselineLength * item.width / 2 + c / 2;
          const centreY = f + b / baselineLength * item.width / 2 + d / 2;
          if (centreX < rect.x || centreX > rect.x + rect.width || centreY < rect.y || centreY > rect.y + rect.height) continue;
        }
        positioned.push(item);
      }
      const text = joinTextItems(positioned);
      const hasText = meaningfulLength(text) > 0;
      // Only a page with text pays for the operator list: is that text drawn invisibly?
      let textLayer: PageTextTaskResult['textLayer'] = 'none';
      if (hasText) {
        const operators = await page.getOperatorList();
        let hidden = false;
        for (let index = 0; index < operators.fnArray.length; index += 1) {
          if (operators.fnArray[index] === api.OPS.setTextRenderingMode && (operators.argsArray[index] as number[])[0] === 3) { hidden = true; break; }
        }
        textLayer = hidden ? 'hidden' : 'visible';
      }
      const untrusted = isUntrustedTextLayer(textLayer, text);
      const result: PageTextTaskResult = { text, itemCount, matchedItems: positioned.length, pageCount: document.numPages, pageWidth: viewport.width, pageHeight: viewport.height, textLayer, garble: garbleSignals(text), untrusted };
      if (!hasText && !rect && payload.render?.skipEmptyPage && !(await page.getOperatorList()).fnArray.length) {
        return { ...result, emptyPage: true };
      }
      if (payload.render && (!hasText || untrusted || payload.render.fullPageImage)) {
        const area = rect ?? { x: 0, y: 0, width: viewport.width, height: viewport.height };
        // At most 4x the PDF size: a small clip still reaches a readable resolution.
        const scale = payload.render.fullPageImage ? payload.render.width / Math.max(area.width, area.height)
          : Math.min(4, Math.max(0.1, payload.render.width / area.width));
        const renderViewport = page.getViewport({ scale, offsetX: -area.x * scale, offsetY: -area.y * scale });
        const width = Math.max(1, Math.ceil(area.width * scale));
        const height = Math.max(1, Math.ceil(area.height * scale));
        const { canvas, context } = (document as unknown as { canvasFactory: { create(width: number, height: number): { canvas: EncodableCanvas; context: unknown } } })
          .canvasFactory.create(width, height);
        await page.render({ canvas: canvas as never, canvasContext: context as never, viewport: renderViewport, background: 'rgb(255,255,255)' }).promise;
        const jpeg = await canvas.encode('jpeg', payload.render.quality);
        result.image = { jpegBase64: jpeg.toString('base64'), width, height };
      }
      return result;
    };
    if (payload.pageIndex !== null && !payload.outline && !payload.inspectDocument
      && !payload.rect && !payload.normalizedRect && !payload.render?.fullPageImage) {
      return withPdfFileRanges(api, await open(payload.sourcePath, 'r'), options, readPage);
    }

    const loading = api.getDocument({ ...options, url: pathToFileURL(payload.sourcePath).href });
    try {
      return await readPage(await loading.promise);
    } finally {
      await loading.destroy().catch(() => undefined);
    }
  },
});
