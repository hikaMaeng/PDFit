import type { OcrScanJob } from '../../../common/protocol/ocr/scan.js';
import type { PdfitI18n } from '../../i18n/usePdfitI18n.js';
import { scanKeys } from './resource.js';

export function scanFeedback(job: OcrScanJob | null, { requestFailed, pagesFailed, hasPages }: {
  requestFailed: boolean;
  pagesFailed: boolean;
  hasPages: boolean;
}, t: PdfitI18n['t']) {
  if (requestFailed) return { job: null, notice: t(scanKeys.requestFailed), pagesNotice: null };

  let notice = null;
  if (job?.status === 'failed' || job?.status === 'stopping') {
    notice = t(scanKeys.failed, { page: job.failedPage ?? job.startPage });
  } else if (job?.status === 'completed') {
    notice = t(scanKeys.completed);
  } else if (job?.status === 'cancelled') {
    notice = t(scanKeys.cancelled);
  }

  const pagesNotice = pagesFailed ? t(scanKeys.pagesFailed) : !hasPages ? t(scanKeys.loading) : null;
  return { job, notice, pagesNotice };
}
