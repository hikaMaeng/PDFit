import { writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

export async function studyComicPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([570, 620]);
  const second = pdf.addPage([570, 620]);
  first.drawText('2.1 Opportunity cost', { x: 55, y: 550, size: 22, font });
  first.drawText('A buyer with a fixed budget gives up one choice to buy more of another.', { x: 55, y: 495, size: 13, font });
  first.drawText('A burger costs $2 and each bus ticket costs 50 cents.', { x: 55, y: 467, size: 13, font });
  first.drawText('If the buyer spends the entire budget, four more tickets cost one burger.', { x: 55, y: 439, size: 13, font });
  second.drawText('2.2 A different section', { x: 55, y: 550, size: 22, font });
  second.drawText('Do not include this page in the opportunity cost lesson.', { x: 55, y: 495, size: 13, font });

  const root = pdf.context.nextRef();
  const a = pdf.context.nextRef();
  const b = pdf.context.nextRef();
  pdf.context.assign(root, pdf.context.obj({ Type: 'Outlines', First: a, Last: b, Count: 2 }));
  pdf.context.assign(a, pdf.context.obj({ Title: PDFString.of('2.1 Opportunity cost'), Parent: root, Next: b, Dest: [first.ref, 'Fit'] }));
  pdf.context.assign(b, pdf.context.obj({ Title: PDFString.of('2.2 A different section'), Parent: root, Prev: a, Dest: [second.ref, 'Fit'] }));
  pdf.catalog.set(PDFName.of('Outlines'), root);
  return pdf.save();
}

if (process.argv[2]) await writeFile(process.argv[2], await studyComicPdf());
