import { degrees, EncryptedPDFError, ParseSpeeds, PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, PDFString, type PDFImage, type PDFObject, type PDFPage } from 'pdf-lib';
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
    const { default: sharp } = await import('sharp');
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

function movePageLabels(pdf: PDFDocument, originalCount: number, index: number, inserting: boolean) {
  const root = pdf.catalog.lookupMaybe(name('PageLabels'), PDFDict);
  if (!root) return;
  const { context } = pdf;
  const ranges = new Map<number, PDFDict>();
  const pending = [root];
  const seen = new Set<PDFDict>();
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const nums = node.lookupMaybe(name('Nums'), PDFArray);
    for (let i = 0; nums && i + 1 < nums.size(); i += 2) {
      const first = nums.lookupMaybe(i, PDFNumber)?.asNumber();
      const label = nums.lookupMaybe(i + 1, PDFDict);
      if (first !== undefined && first >= 0 && first < originalCount && Number.isInteger(first) && label) ranges.set(first, label);
    }
    for (const child of node.lookupMaybe(name('Kids'), PDFArray)?.asArray() ?? []) {
      const dict = context.lookupMaybe(child, PDFDict);
      if (dict) pending.push(dict);
    }
  }
  if (!ranges.size) return;
  if (!ranges.has(0)) ranges.set(0, context.obj({ S: 'D' }));
  const keys = [...ranges.keys()].sort((a, b) => a - b);
  const nums = PDFArray.withContext(context);
  let range = 0;
  const add = (target: number, label: PDFDict) => { nums.push(PDFNumber.of(target)); nums.push(label); };
  for (let source = 0; source < originalCount; source++) {
    if (keys[range + 1] === source) range++;
    if (!inserting && source === index) continue;
    const target = source + (source >= index ? inserting ? 1 : -1 : 0);
    if (source === keys[range] || (inserting ? source === index : source === index + 1)) {
      const label = ranges.get(keys[range])!.clone(context);
      if (label.has(name('S'))) {
        const start = label.lookupMaybe(name('St'), PDFNumber)?.asNumber() ?? 1;
        label.set(name('St'), PDFNumber.of(start + source - keys[range]));
      }
      if (inserting && source === index) add(index, context.obj({ P: PDFString.of('') }));
      add(target, label);
    }
  }
  if (inserting && index === originalCount) add(index, context.obj({ P: PDFString.of('') }));
  pdf.catalog.set(name('PageLabels'), context.obj({ Nums: nums }));
}

/** Traverse the PDF object graph and leave superseded content out of the rewritten file. */
function cleanObjects(pdf: PDFDocument, deleted: ReadonlySet<PDFRef>) {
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
      if (deleted.has(object.get(0) as PDFRef) && destinationModes.has(object.get(1) as PDFName)) object.set(0, PDFNull);
      for (const value of object.asArray()) pending.push(value);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(ref)) context.delete(ref);
  }
}

// Some PDF writers leave default fonts and appearance settings in an empty form.
// A widget can be present on a page even if the field tree does not list it.
export function hasEmptyAcroForm(pdf: PDFDocument): boolean {
  try {
    const form = pdf.catalog.lookup(name('AcroForm'), PDFDict);
    if (form.lookup(name('Fields'), PDFArray).size() !== 0 ||
        form.has(name('XFA')) || form.has(name('SigFlags')) || form.has(name('CO'))) return false;
    return pdf.getPages().every(page => {
      const annotations = page.node.lookupMaybe(name('Annots'), PDFArray);
      return !annotations?.asArray().some(ref =>
        pdf.context.lookup(ref, PDFDict).lookup(name('Subtype'), PDFName) === name('Widget'));
    });
  } catch {
    // Malformed or unresolved form and annotation references are not safe to split.
    return false;
  }
}

export async function loadEditablePdf(source: Uint8Array): Promise<PDFDocument | { error: PdfPageEditErrorCode }> {
  let pdf: PDFDocument;
  try {
    // This dedicated worker can parse and serialize without yielding to UI timers.
    pdf = await PDFDocument.load(source, { parseSpeed: ParseSpeeds.Fastest, updateMetadata: false, throwOnInvalidObject: true });
  } catch (error) {
    return { error: error instanceof EncryptedPDFError ? 'unsupported' : 'invalid' };
  }
  if (pdf.catalog.has(name('Perms')) || pdf.context.enumerateIndirectObjects().some(([, object]) =>
    object instanceof PDFDict && (object.get(name('Type')) === name('Sig') || object.get(name('FT')) === name('Sig')) &&
    (object.has(name('ByteRange')) || object.has(name('V'))))) return { error: 'unsupported' };
  return pdf;
}

export async function editPdfOperations(source: Uint8Array, operations: Iterable<PdfPageEditInput>,
  expectedPageCount?: number): Promise<PdfPageEditResult> {
  const pdf = await loadEditablePdf(source);
  if ('error' in pdf) return pdf;

  // pdf-lib caches getPages() across removePage(). Keep our own ordered list
  // so the next operation always addresses the page visible after this edit.
  const pages = pdf.getPages().slice();
  const deleted = new Set<PDFRef>();
  let needsCleanup = false;
  let change: PdfPageEditChange | undefined;
  for (const { page: pageNumber, operation, image } of operations) {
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
        const index = operation === 'insert-before' ? pageNumber - 1 : pageNumber;
        movePageLabels(pdf, pages.length, index, true);
        const inserted = pdf.insertPage(index, [width, height]);
        pages.splice(index, 0, inserted);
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
        if (operation === 'delete') {
          movePageLabels(pdf, pages.length, pageNumber - 1, false);
          pdf.removePage(pageNumber - 1);
          pages.splice(pageNumber - 1, 1);
          deleted.add(page.ref);
        }
        if (picture && box) drawPageImage(page, picture, box, rotation);
        needsCleanup = true;
      }
    }
    change = { page: pageNumber, pageCount: pages.length, operation, rotationBasis };
  }
  if (!change) return { error: 'invalid' };
  if (expectedPageCount !== undefined && expectedPageCount !== pages.length) return { error: 'conflict' };
  if (needsCleanup) {
    await pdf.flush();
    cleanObjects(pdf, deleted);
  }
  return {
    bytes: await pdf.save({ objectsPerTick: Infinity, addDefaultPage: false, updateFieldAppearances: false }),
    change,
  };
}
