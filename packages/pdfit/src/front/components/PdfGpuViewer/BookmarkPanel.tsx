import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { Box, Typography } from '@mui/material';
import { useMemo, type ReactNode } from 'react';
import { ViewerPopupLayer, useViewerPopupGeometry } from '../../hooks/useViewerPopupGeometry.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';
import { savedPosition } from './useDraggablePalette.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';

type Props = {
  id: string;
  bookKey: string;
  armed: boolean;
  count: number;
  onClose: () => void;
  onRefresh?: () => void | Promise<unknown>;
  children: ReactNode;
};

export function BookmarkPanel({ id, bookKey, armed, count, onClose, onRefresh, children }: Props) {
  const { t } = usePdfitI18n();
  const initialPosition = useMemo(() => savedPosition('pdfit.viewerClipList.position', { x: 80, y: 12 }), []);
  const showHint = armed || count === 0;
  // A card can include a comment line. Leave room for a wrapped hint above it.
  const initialHeight = count === 0 ? 96 : 66 + (armed ? 50 : 0) + count * 164;
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind: 'clips', bookKey, open: true, minWidth: 210, minHeight: 96,
    defaultRect: () => ({ ...initialPosition, width: 220, height: Math.min(480, initialHeight) }),
  });
  return (
    <ViewerPopupLayer id={layerId}><Box
      id={id}
      ref={popupRef}
      component="aside"
      aria-label={t(RSC.clipPanel)}
      sx={{
        position: 'absolute', top: rect.y, left: rect.x,
        width: rect.width, height: rect.height, overflow: 'hidden',
        boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
        bgcolor: (theme) => theme.palette.mode === 'light' ? '#f5efe4' : '#242426',
        border: '1px solid', borderColor: 'divider', borderRadius: 1, boxShadow: 4,
      }}
    >
      <Box component="header" {...viewerPopupTitleBarProps(moveHandleProps, t(RSC.moveClipPanel))}
        sx={{ ...viewerPopupTitleBarSx, display: 'flex', flexShrink: 0, alignItems: 'center', gap: 0.5, p: 0.5 }}>
        <Box sx={{ flex: 1, minWidth: 0, minHeight: 32, display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, color: 'text.secondary' }}>
          <DragIndicatorIcon fontSize="small" />
          <Typography variant="caption" noWrap>{t(RSC.clipPanel)}</Typography>
        </Box>
        {onRefresh && <ViewerPopupRefreshButton onRefresh={onRefresh} />}
        <ViewerPopupCloseButton onClose={onClose} />
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', px: 1, mb: '24px' }}>
        {showHint ? <Typography component="p" variant="caption" color="text.secondary" sx={{ px: 0.5, mb: 0.75 }}>{t(armed ? RSC.dragToCapture : RSC.clipsEmpty)}</Typography> : null}
        {children}
      </Box>
      <ViewerPopupResizeHandle {...resizeHandleProps} />
    </Box></ViewerPopupLayer>
  );
}
