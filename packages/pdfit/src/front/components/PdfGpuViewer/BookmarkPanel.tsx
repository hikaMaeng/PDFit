import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { Box, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';
import { useDraggablePalette } from './useDraggablePalette.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';

type Props = {
  id: string;
  armed: boolean;
  empty: boolean;
  onClose: () => void;
  onRefresh?: () => void | Promise<unknown>;
  children: ReactNode;
};

export function BookmarkPanel({ id, armed, empty, onClose, onRefresh, children }: Props) {
  const { t } = usePdfitI18n();
  const { paletteRef, position, dragHandleProps } = useDraggablePalette('pdfit.viewerClipList.position', { x: 80, y: 12 });
  return (
    <Box
      id={id}
      ref={paletteRef}
      component="aside"
      aria-label={t(RSC.clipPanel)}
      sx={{
        position: 'absolute', zIndex: 9, top: position.y, left: position.x,
        width: 220, maxWidth: 'calc(100% - 16px)', maxHeight: 'min(480px, 100% - 16px)',
        boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
        bgcolor: (theme) => theme.palette.mode === 'light' ? '#f5efe4' : '#242426',
        border: '1px solid', borderColor: 'divider', borderRadius: 1, boxShadow: 4,
      }}
    >
      <Box component="header" {...viewerPopupTitleBarProps(dragHandleProps, t(RSC.moveClipPanel))}
        sx={{ ...viewerPopupTitleBarSx, display: 'flex', flexShrink: 0, alignItems: 'center', gap: 0.5, p: 0.5 }}>
        <Box sx={{ flex: 1, minWidth: 0, minHeight: 32, display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, color: 'text.secondary' }}>
          <DragIndicatorIcon fontSize="small" />
          <Typography variant="caption" noWrap>{t(RSC.clipPanel)}</Typography>
        </Box>
        {onRefresh && <ViewerPopupRefreshButton onRefresh={onRefresh} />}
        <ViewerPopupCloseButton onClose={onClose} />
      </Box>
      <Box sx={{ minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', px: 1 }}>
        {armed || empty ? <Typography component="p" variant="caption" color="text.secondary" sx={{ px: 0.5, mb: 0.75 }}>{t(armed ? RSC.dragToCapture : RSC.clipsEmpty)}</Typography> : null}
        {children}
      </Box>
    </Box>
  );
}
