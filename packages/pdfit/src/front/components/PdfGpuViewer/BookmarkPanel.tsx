import { Box, Typography } from '@mui/material';
import { useMemo, type ReactNode } from 'react';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';
import { savedPosition } from './useDraggablePalette.js';
import { ViewerPopupFrame } from '../viewer-popup/ViewerPopupFrame.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';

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
  const initialHeight = count === 0 ? 96 : 70 + (armed ? 50 : 0) + count * 164;
  return (
    <ViewerPopupFrame kind="clips" bookKey={bookKey} id={id} component="aside" position="absolute"
      ariaLabel={t(RSC.clipPanel)} title={t(RSC.clipPanel)} moveLabel={t(RSC.moveClipPanel)}
      // The panel reopens with the reader, so it must not take focus from the page.
      autoFocus={false} minWidth={210} minHeight={96}
      defaultRect={() => ({ ...initialPosition, width: 220, height: Math.min(480, initialHeight) })}
      actions={onRefresh && <ViewerPopupRefreshButton onRefresh={onRefresh} />}
      sx={{ borderRadius: 1, boxShadow: 4, bgcolor: (theme) => theme.palette.mode === 'light' ? '#f5efe4' : '#242426' }}
      onClose={onClose}>
      <Box data-popup-body="" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', px: 1, pt: .5, mb: '24px' }}>
        {showHint ? <Typography component="p" variant="caption" color="text.secondary" sx={{ px: 0.5, mb: 0.75 }}>{t(armed ? RSC.dragToCapture : RSC.clipsEmpty)}</Typography> : null}
        {children}
      </Box>
    </ViewerPopupFrame>
  );
}
