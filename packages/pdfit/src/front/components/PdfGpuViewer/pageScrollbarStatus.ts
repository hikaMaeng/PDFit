import type { SpeechPageProgress } from '../../../common/protocol/ocr/scan.js';
import type { ScanPageStatus } from '../ViewerToolbar/scanPageAppearance.js';

export function pageScrollbarStatus(scan: ScanPageStatus | undefined, speech?: SpeechPageProgress) {
  if (scan !== 'saved' || !speech?.total) return scan;
  if (speech.ready === 0) return 'script';
  return speech.ready === speech.total ? 'audio' : 'partial';
}
