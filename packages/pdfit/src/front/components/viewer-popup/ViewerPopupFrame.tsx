import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Box, Paper, Portal, Typography } from '@mui/material';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { useViewerPopupGeometry, ViewerPopupLayer, viewerPopupBookKey } from '../../hooks/useViewerPopupGeometry.js';
import type { PopupBounds, PopupRect, ViewerPopupKind } from '../../model/viewerPopupGeometry.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from './ViewerPopupCloseButton.js';
import { ViewerPopupResizeHandle } from './ViewerPopupResizeHandle.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from './viewerPopupTitleBar.js';

export type ViewerPopupFrameProps = {
  kind: ViewerPopupKind;
  /** Position and size are remembered per book. */
  book?: { folder: string; filename: string; driveFileId?: string | null };
  id?: string;
  testId?: string;
  title: string;
  icon?: ReactNode;
  /** Controls shown in the title bar, before the close button. */
  actions?: ReactNode;
  defaultRect?: (bounds: PopupBounds) => PopupRect;
  minWidth?: number;
  minHeight?: number;
  onClose: () => void;
  children: ReactNode;
};

const sidePanel = ({ width, height }: PopupBounds): PopupRect => ({ x: width - 488, y: 72, width: 480, height: Math.min(720, height - 96) });

/**
 * The one structure of a modeless viewer popup: a title bar that raises and moves it,
 * a resize corner, a close button, Escape, and focus on opening.
 */
export function ViewerPopupFrame({ kind, book, id, testId, title, icon, actions, defaultRect = sidePanel,
  minWidth = 320, minHeight = 300, onClose, children }: ViewerPopupFrameProps) {
  const titleId = useId();
  const heading = useRef<HTMLDivElement>(null);
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind, bookKey: book ? viewerPopupBookKey(book) : 'library', defaultRect, minWidth, minHeight, open: true,
  });
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <Portal><ViewerPopupLayer id={layerId}><Paper ref={popupRef} id={id} data-testid={testId} role="dialog" aria-modal={false} aria-labelledby={titleId} elevation={16}
    onKeyDown={event => {
      // Viewer shortcuts must not fire while the reader works inside a popup.
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) onClose();
    }}
    sx={{ position: 'fixed', left: rect.x, top: rect.y, width: rect.width, height: rect.height, boxSizing: 'border-box',
      display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 2, border: 1, borderColor: 'divider',
      bgcolor: 'background.paper', backgroundImage: 'none' }}>
    <Box component="header" ref={heading} {...viewerPopupTitleBarProps(moveHandleProps)} dir="ltr"
      sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: .75, pl: 1,
        paddingRight: VIEWER_POPUP_CLOSE_INSET, py: .75, borderBottom: 1, borderColor: 'divider' }}>
      <DragIndicatorIcon fontSize="small" color="action" />
      {icon}
      <Typography id={titleId} component="h2" variant="subtitle2" fontWeight={700} noWrap>{title}</Typography>
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: .5 }}>{actions}</Box>
      <ViewerPopupCloseButton onClose={onClose} />
    </Box>
    {children}
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper></ViewerPopupLayer></Portal>;
}
