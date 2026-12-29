import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { OcrScanJob } from '../../common/protocol/ocr/scan.js';

export const ocrRunSchema = `
  CREATE TABLE IF NOT EXISTS reader_ocr_runs (
    folder TEXT NOT NULL, filename TEXT NOT NULL, job JSONB NOT NULL, token UUID NOT NULL,
    expires_at TIMESTAMPTZ, cancel_requested BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY(folder,filename),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  ALTER TABLE book_registration_scans ADD COLUMN IF NOT EXISTS retry_after TIMESTAMPTZ;
  ALTER TABLE book_registration_scans ADD COLUMN IF NOT EXISTS last_failure TEXT;
`;

const deadline = "clock_timestamp() + interval '90 seconds'";
type Row = { job: OcrScanJob; cancel_requested: boolean; expired: boolean };
function view(row?: Row): OcrScanJob | null {
  if (!row) return null;
  if (row.expired) return { ...row.job, status: 'failed', failure: 'error', activePages: [], modelPages: {}, scanQueue: undefined };
  return row.cancel_requested ? { ...row.job, status: 'cancelling' } : row.job;
}

// An account has one current scan per book. The public job ID is not a write capability.
export class OcrRuns {
  constructor(private readonly db: Pool) {}

  async get(folder: string, filename: string) {
    const { rows } = await this.db.query<Row>(`SELECT job,cancel_requested,expires_at<=clock_timestamp() AS expired
      FROM reader_ocr_runs WHERE folder=$1 AND filename=$2`, [folder, filename]);
    return view(rows[0]);
  }

  async acquire(folder: string, filename: string, startPage: number, endPage?: number, id: string = randomUUID()) {
    const job: OcrScanJob = { id, status: 'running', startPage, endPage, pageCount: null, activePages: [], modelPages: {}, processedPages: 0 };
    const token = randomUUID();
    const result = await this.db.query(`INSERT INTO reader_ocr_runs AS r(folder,filename,job,token,expires_at)
      SELECT folder,filename,$3,$4,${deadline} FROM books WHERE folder=$1 AND filename=$2 AND available
      ON CONFLICT(folder,filename) DO UPDATE SET job=excluded.job,token=excluded.token,expires_at=excluded.expires_at,cancel_requested=false
      WHERE (r.expires_at IS NULL OR r.expires_at<=clock_timestamp()) AND r.job->>'id'<>$5`,
      [folder, filename, job, token, id]);
    if (result.rowCount) return { token, job };
    const current = await this.get(folder, filename);
    if (!current) throw Object.assign(new Error('Book not found'), { status: 404 });
    return { token: null, job: current };
  }

  async cancel(folder: string, filename: string, id: string) {
    await this.db.query(`UPDATE reader_ocr_runs SET cancel_requested=true
      WHERE folder=$1 AND filename=$2 AND job->>'id'=$3 AND expires_at>clock_timestamp()`, [folder, filename, id]);
    return this.get(folder, filename);
  }

  async publish(folder: string, filename: string, token: string, job: OcrScanJob, terminal: boolean) {
    const { rows } = await this.db.query<Row>(`UPDATE reader_ocr_runs
      SET job=CASE WHEN $5 AND cancel_requested THEN jsonb_set($4::jsonb,'{status}','"cancelled"') ELSE $4::jsonb END,
        expires_at=CASE WHEN $5 THEN NULL ELSE ${deadline} END,
        cancel_requested=cancel_requested AND NOT $5
      WHERE folder=$1 AND filename=$2 AND token=$3 AND expires_at>clock_timestamp()
      RETURNING job,cancel_requested,false AS expired`, [folder, filename, token, job, terminal]);
    return view(rows[0]);
  }
}
