import { parentPort } from 'node:worker_threads';
import { degrees, EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, type PDFImage, type PDFObject, type PDFPage } from 'pdf-lib';
import sharp from 'sharp';
import { isPdfPageInsertion, type PdfPageEditChange, type PdfPageEditErrorCode, type PdfPageEditOperation } from '../../common/protocol/pdf-page-edit/index.js';

export interface PdfPageEditInput {
  page: number;
  operation: PdfPageEditOperation;
  image?: Uint8Array;
}

export type PdfPageEditResult = { bytes: Uint8Array; change: PdfPageEditChange } | { error: PdfPageEditErrorCode };

const name = PDFName.of;

function visibleBox(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const left = Math.max(media.x, crop.x);
  const bottom = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - left;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - bottom;
  if (![left, bottom, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { left, bottom, width, height };
}

function drawPageImage(page: PDFPage, replacement: PDFImage, { left, bottom, width, height }: NonNullable<ReturnType<typeof visibleBox>>, rotation: number) {
  const rotated = rotation === 90 || rotation === 270;
  const scale = Math.min((rotated ? height : width) / replacement.width, (rotated ? width : height) / replacement.height);
  const imageWidth = replacement.width * scale;
  const imageHeight = replacement.height * scale;
  const x = left + (width - (rotated ? imageHeight : imageWidth)) / 2;
  const y = bottom + (height - (rotated ? imageWidth : imageHeight)) / 2;
  page.drawImage(replacement, {
    x: x + (rotation === 90 || rotation === 180 ? (rotated ? imageHeight : imageWidth) : 0),
    y: y + (rotation === 180 || rotation === 270 ? (rotated ? imageWidth : imageHeight) : 0),
    width: imageWidth, height: imageHeight, rotate: degrees(rotation),
  });
}

async function embedPageImage(pdf: PDFDocument, bytes: Uint8Array): Promise<PDFImage | null> {
  try {
    const decoder = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'warning' });
    const { format, pages, orientation, space } = await decoder.metadata();
    if (!['jpeg', 'png', 'webp'].includes(format ?? '') || (pages ?? 1) > 1) return null;
    if (format === 'jpeg' && (orientation ?? 1) === 1 && space === 'srgb') {
      await decoder.stats();
      return await pdf.embedJpg(bytes);
    }
    return await pdf.embedPng(await decoder.autoOrient().flatten({ background: 'white' }).toColourspace('srgb').png().toBuffer());
  } catch {
    return null;
  }
}

const destinationModes = new Set(['XYZ', 'Fit', 'FitH', 'FitV', 'FitR', 'FitB', 'FitBH', 'FitBV'].map(name));

/** Traverse the PDF object graph and leave superseded content out of the rewritten file. */
function cleanObjects(pdf: PDFDocument, deleted?: { from: PDFRef; to: PDFRef }) {
  const { context } = pdf;
  const seen = new Set<PDFObject>();
  const pending: Array<PDFObject | undefined> = Object.values(context.trailerInfo);
  while (pending.length) {
    const object = pending.pop();
    if (!object || seen.has(object)) continue;
    seen.add(object);
    if (object instanceof PDFRef) pending.push(context.lookup(object));
    else if (object instanceof PDFStream) pending.push(object.dict);
    else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) pending.push(value);
    } else if (object instanceof PDFArray) {
      if (deleted && object.get(0) === deleted.from && destinationModes.has(object.get(1) as PDFName)) object.set(0, deleted.to);
      for (const value of object.asArray()) pending.push(value);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(ref)) context.delete(ref);
  }
}

async function edit(source: Uint8Array, { page: pageNumber, operation, image }: PdfPageEditInput): Promise<PdfPageEditResult> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(source, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (error) {
    return { error: error instanceof EncryptedPDFError ? 'unsupported' : 'invalid' };
  }
  if (pdf.catalog.has(name('Perms')) || pdf.context.enumerateIndirectObjects().some(([, object]) =>
    object instanceof PDFDict && (object.get(name('Type')) === name('Sig') || object.get(name('FT')) === name('Sig')) &&
    (object.has(name('ByteRange')) || object.has(name('V'))))) return { error: 'unsupported' };

  const pages = pdf.getPages();
  const page = pages[pageNumber - 1];
  if (!page) return { error: 'invalid' };
  const rotation = (page.getRotation().angle % 360 + 360) % 360;
  if (rotation % 90 !== 0) return { error: 'unsupported' };
  let rotationBasis: PdfPageEditChange['rotationBasis'];
  if (operation === 'left' || operation === 'right') {
    const box = visibleBox(page);
    const unit = page.node.lookupMaybe(name('UserUnit'), PDFNumber)?.asNumber() ?? 1;
    if (box && Number.isFinite(unit) && unit > 0) {
      const quarterTurn = rotation === 90 || rotation === 270;
      rotationBasis = { width: unit * (quarterTurn ? box.height : box.width), height: unit * (quarterTurn ? box.width : box.height) };
    }
    page.setRotation(degrees((rotation + (operation === 'left' ? 270 : 90)) % 360));
  } else {
    const picture = image ? await embedPageImage(pdf, image) : null;
    if (image && !picture) return { error: 'image' };
    if (isPdfPageInsertion(operation)) {
      const box = visibleBox(page);
      if (!box) return { error: 'unsupported' };
      const quarterTurn = rotation === 90 || rotation === 270;
      const width = quarterTurn ? box.height : box.width;
      const height = quarterTurn ? box.width : box.height;
      const inserted = pdf.insertPage(operation === 'insert-before' ? pageNumber - 1 : pageNumber, [width, height]);
      if (picture) drawPageImage(inserted, picture, { left: 0, bottom: 0, width, height }, 0);
    } else {
      const annotations = page.node.lookupMaybe(name('Annots'), PDFArray);
      if (annotations?.asArray().some((ref) =>
        pdf.context.lookupMaybe(ref, PDFDict)?.get(name('Subtype')) === name('Widget'))) return { error: 'unsupported' };
      if (operation === 'delete' && pages.length === 1) return { error: 'last-page' };
      const box = visibleBox(page);
      if (picture && !box) return { error: 'unsupported' };
      // Keep the page reference for an image replacement so internal links still work.
      for (const key of ['Contents', 'Annots', 'AA', 'Thumb', 'Group', 'StructParents']) page.node.delete(name(key));
      page.node.set(name('Resources'), pdf.context.obj({}));
      if (operation === 'delete') pdf.removePage(pageNumber - 1);
      if (picture && box) drawPageImage(page, picture, box, rotation);
      await pdf.flush();
      cleanObjects(pdf, operation === 'delete'
        ? { from: page.ref, to: (pages[pageNumber] ?? pages[pageNumber - 2]).ref }
        : undefined);
    }
  }
  return {
    bytes: await pdf.save({ addDefaultPage: false, updateFieldAppearances: false }),
    change: { page: pageNumber, pageCount: pdf.getPageCount(), operation, rotationBasis },
  };
}

if (!parentPort) throw new Error('PDF page editing requires a worker.');
const port = parentPort;
port.once('message', async ({ source, input }: { source: Uint8Array; input: PdfPageEditInput }) => {
  const result = await edit(source, input);
  port.postMessage(result, 'bytes' in result ? [result.bytes.buffer as ArrayBuffer] : []);
  port.close();
});
