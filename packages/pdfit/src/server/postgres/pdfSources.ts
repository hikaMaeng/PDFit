import type { PoolClient } from 'pg';
import type { PageEditBook } from '../pdf-page-edit/journal.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';

export const pdfSourceSchema = `
  CREATE TABLE IF NOT EXISTS reader_pdf_sources (
    folder text NOT NULL, filename text NOT NULL, development boolean NOT NULL,
    revision text NOT NULL, digest text NOT NULL, identity text,
    PRIMARY KEY(folder,filename,development),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
`;

// Call with the book locked. A repeated observation of one logical revision
// may move to another file, but it may never change the recorded contents.
export async function recordPdfSource(client: PoolClient, book: PageEditBook, revision: string,
  digest: string, identity?: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new PdfPageEditError('conflict');
  const result = await client.query(`INSERT INTO reader_pdf_sources AS s(folder,filename,development,revision,digest,identity)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(folder,filename,development) DO UPDATE
    SET revision=excluded.revision,digest=excluded.digest,identity=excluded.identity
    WHERE s.revision<>excluded.revision OR s.digest=excluded.digest`,
    [book.folder, book.filename, !pdfitBackgroundTasksEnabled(), revision, digest, identity]);
  if (result.rowCount !== 1) throw new PdfPageEditError('conflict');
}
