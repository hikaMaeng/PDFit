import { purple } from '@mui/material/colors';
import type { Theme } from '@mui/material/styles';
import type { OcrScanJob } from '../../../common/protocol/ocr/scan.js';
import type { SavedScanPages } from '../../model/ocrScanModel.js';
import { scanKeys } from './resource.js';

export const pageStatusKeys = {
  saved: scanKeys.saved,
  blank: scanKeys.blank,
  unsaved: scanKeys.unsaved,
  queued: scanKeys.pageQueued,
  inferring: scanKeys.pageInferring,
} as const;

export type ScanPageStatus = keyof typeof pageStatusKeys;
const pageStatusColors = { saved: 'success', queued: 'warning', inferring: 'info' } as const;

export function scanPageColor(status: ScanPageStatus, theme: Theme): string {
  if (status === 'blank') return theme.palette.mode === 'dark' ? purple[300] : purple[700];
  if (status === 'unsaved') return theme.palette.divider;
  return theme.palette[pageStatusColors[status]].main;
}

export function scanPageStatuses(pages: SavedScanPages | null, job: OcrScanJob | null) {
  const queue = job?.status === 'running' ? job.scanQueue : undefined;
  const nextPage = queue?.nextPage;
  const queueEnd = job?.endPage ?? job?.pageCount ?? 0;
  const retries = new Set(queue?.retryPages);

  return (page: number): ScanPageStatus | undefined => {
    const modelPhase = job?.modelPages?.[page];
    if (modelPhase === 'running') return 'inferring';
    const saved = pages?.get(page - 1);
    if (saved) return saved;
    if ((job?.status === 'running' && modelPhase === 'queued') || retries.has(page)
      || (nextPage != null && page >= nextPage && page <= queueEnd)) return 'queued';
    return pages ? 'unsaved' : undefined;
  };
}
