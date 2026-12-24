import type { ReactNode } from 'react';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { PopupBounds } from '../../model/viewerPopupGeometry.js';
import { ViewerPopupFrame } from '../viewer-popup/ViewerPopupFrame.js';
import { comicKeys as k } from './resource.js';

function readingRect(bounds: PopupBounds) {
  return { x: Math.max(0, Math.round((bounds.width - 600) / 2)), y: 12, width: 600, height: 680 };
}
function queueRect(bounds: PopupBounds) {
  return { x: Math.max(0, bounds.width - 460 - 12), y: 18, width: 460, height: 380 };
}
type Props = {
  kind: 'study-comic' | 'study-comic-queue';
  bookKey: string;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
};

export function StudyComicPopup({ kind, bookKey, title, subtitle, onClose, children }: Props) {
  const { t } = usePdfitI18n();
  const queue = kind === 'study-comic-queue';
  return <ViewerPopupFrame kind={kind} bookKey={bookKey} position="absolute" testId={queue ? 'study-comic-queue' : 'study-comic-dialog'}
    title={title} subtitle={subtitle} moveLabel={t(k.move)} defaultRect={queue ? queueRect : readingRect}
    minWidth={300} minHeight={220} onClose={onClose}>
    {children}
  </ViewerPopupFrame>;
}
