import { useEffect, useId, useRef, type ReactNode } from 'react';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { Box, Paper, Typography } from '@mui/material';
import { ViewerPopupLayer, useViewerPopupGeometry } from '../../hooks/useViewerPopupGeometry.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { PopupBounds } from '../../model/viewerPopupGeometry.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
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
  const titleId = useId();
  const heading = useRef<HTMLDivElement>(null);
  const queue = kind === 'study-comic-queue';
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind, bookKey, defaultRect: queue ? queueRect : readingRect, minWidth: 300, minHeight: 220, open: true,
  });
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  return <ViewerPopupLayer id={layerId}><Paper ref={popupRef} role="dialog" aria-modal={false} aria-labelledby={titleId}
    data-testid={queue ? 'study-comic-queue' : 'study-comic-dialog'} elevation={16}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    }}
    sx={{ boxSizing: 'border-box', position: 'absolute',
      left: rect.x, top: rect.y, width: rect.width, height: rect.height, display: 'flex', flexDirection: 'column',
      overflow: 'hidden', borderRadius: 2, border: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: 'none' }}>
    <Box component="header" ref={heading} {...viewerPopupTitleBarProps(moveHandleProps, t(k.move))}
      dir="ltr" sx={{ ...viewerPopupTitleBarSx, display: 'flex', gap: 0.75, alignItems: 'center', pl: 1,
        paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
      <DragIndicatorIcon fontSize="small" color="action" />
      <Box dir="auto" sx={{ flex: 1, minWidth: 0 }}>
        <Typography id={titleId} component="h2" variant="subtitle2" fontWeight={700}>{title}</Typography>
        {subtitle && <Typography variant="caption" color="text.secondary">{subtitle}</Typography>}
      </Box>
      <ViewerPopupCloseButton onClose={onClose} />
    </Box>
    {children}
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper></ViewerPopupLayer>;
}
