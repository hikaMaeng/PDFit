import type { PageStatusSnapshot } from '../../model/ocrScanModel.js';
import type { SpeechPageProgress } from '../../../common/protocol/ocr/scan.js';
import type { ScanPageStatus } from '../ViewerToolbar/scanPageAppearance.js';

export function pageScrollbarStatus(scan: ScanPageStatus | undefined, speech?: SpeechPageProgress) {
  if (scan !== 'saved' || !speech?.total) return scan;
  if (speech.ready === 0) return 'script';
  return speech.ready === speech.total ? 'audio' : 'partial';
}

export type PageStatus = NonNullable<ReturnType<typeof pageScrollbarStatus>>;

export function pageStatuses(markers: PageStatusSnapshot | null) {
  const job = markers?.job;
  const pages = markers?.pages;
  const queue = job?.status === 'running' ? job.scanQueue : undefined;
  const nextPage = queue?.nextPage;
  const queueEnd = job?.endPage ?? job?.pageCount ?? 0;
  const retries = new Set(queue?.retryPages);

  return (page: number): PageStatus | undefined => {
    const modelPhase = job?.modelPages?.[page];
    if (modelPhase === 'running') return 'inferring';
    const saved = pages?.get(page - 1);
    if (saved) return pageScrollbarStatus(saved, markers?.speech?.get(page - 1));
    if ((job?.status === 'running' && modelPhase === 'queued') || retries.has(page)
      || (nextPage != null && page >= nextPage && page <= queueEnd)) return 'queued';
    return pages ? 'unsaved' : undefined;
  };
}
