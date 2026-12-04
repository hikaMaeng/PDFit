import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildPdf } from '../../../../packages/pdfit/tests/fixtures/pdfFixture.mjs';

const [booksDirectory] = process.argv.slice(2);
if (!booksDirectory) throw new Error('Usage: node apps/pdfit/tests/fixtures/scan-library.mjs <books-directory>');

const fixtures = {
  'Mixed.pdf': ['Outside start', 'Seed text', '', '', 'Tail text'],
  'Other.pdf': ['', '', '', 'Finish text'],
  'Failure.pdf': ['', '', '', 'Embedded tail text'],
  'Priority.pdf': ['', '', 'Second book tail'],
  'Parallel.pdf': Array.from({ length: 40 }, (_, index) => `Page ${index + 1}`),
};
const folder = path.join(booksDirectory, 'Scan');
await mkdir(folder, { recursive: true });
for (const [filename, labels] of Object.entries(fixtures)) {
  const target = path.join(folder, filename);
  const outline = filename === 'Parallel.pdf' ? { title: 'Embedded fixture chapter', page: 2 } : undefined;
  await writeFile(target, buildPdf({ labels, outline }));
  const modified = 1_700_000_000.00075;
  await utimes(target, modified, modified);
}
