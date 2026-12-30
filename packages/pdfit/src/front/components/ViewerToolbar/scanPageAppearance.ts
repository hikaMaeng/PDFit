import { purple } from '@mui/material/colors';
import type { Theme } from '@mui/material/styles';
import type { SpeechPageProgress } from '../../../common/protocol/ocr/scan.js';
import type { PdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { PageStatus } from '../PdfGpuViewer/pageScrollbarStatus.js';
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

export function describePageStatus(status: PageStatus, progress: SpeechPageProgress | undefined,
  t: PdfitI18n['t'], number: Intl.NumberFormat) {
  if (status !== 'script' && status !== 'partial' && status !== 'audio') return t(pageStatusKeys[status]);
  if (!progress) return;
  const count = t(status === 'audio' ? scanKeys.audioReady : scanKeys.audio,
    { ready: number.format(progress.ready), total: number.format(progress.total) });
  return status === 'script' ? [t(scanKeys.script), count].join(' · ') : count;
}
