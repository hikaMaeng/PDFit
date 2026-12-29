import { createHash } from 'node:crypto';
import type { CachedPageOcrRecord } from './ocrService.js';

export function pageRevision(record: CachedPageOcrRecord, stamp: string) {
  return record.source === 'none' ? undefined : createHash('sha256')
    .update(JSON.stringify([stamp, record.pageIndex, record.source, record.edited, record.text])).digest('hex');
}
