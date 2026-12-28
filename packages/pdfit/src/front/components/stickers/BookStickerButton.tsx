import { useEffect, useId, useMemo, useSyncExternalStore } from 'react';
import { Alert, Badge, Box, Button, Dialog, DialogContent, DialogTitle, IconButton, Typography } from '@mui/material';
import StickyNote2OutlinedIcon from '@mui/icons-material/StickyNote2Outlined';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { stickerUrl } from '../../api/stickers.js';
import { BookStickers, sortedStickers, watchStickers } from '../../model/stickers.js';
import { openViewer, type OpenViewerRequest } from '../../viewer/openViewer.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { RSC } from './resource.js';

export function BookStickerButton({ book, disabled }: { book: OpenViewerRequest & { url: string }; disabled: boolean }) {
  const model = useMemo(() => new BookStickers(book.url), [book.url]);
  useSyncExternalStore(model.subscribe, model.snapshot);
  useEffect(() => disabled ? undefined : watchStickers(model), [model, disabled]);
  const { t, language } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(model.open);
  const label = model.count === undefined ? t(RSC.title) : t(RSC.count, { count: model.count });
  return <>
    <IconButton size="small" title={label} aria-label={label} aria-haspopup="dialog" disabled={disabled}
      data-testid="book-stickers" onClick={model.show} sx={{ color: '#67d4c2', flexShrink: 0, pointerEvents: 'auto' }}>
      <Badge color="primary" showZero badgeContent={model.count} sx={{ '& .MuiBadge-badge': { fontSize: 10, height: 15, minWidth: 15, px: .4 } }}>
        <StickyNote2OutlinedIcon />
      </Badge>
    </IconButton>
    {model.open && <Dialog open fullWidth maxWidth="sm" onClose={model.close} aria-labelledby={title} PaperProps={{ ref: paperRef }}>
      <DialogTitle {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography id={title} component="span" fontWeight={700} noWrap flex={1}>{label} · {book.filename}</Typography>
        <ViewerPopupCloseButton onClose={model.close} />
      </DialogTitle>
      <DialogContent>
        {model.failed ? <Alert severity="error" action={<Button onClick={model.show}>{t(RSC.retry)}</Button>}>{t(RSC.error)}</Alert>
          : !model.pages ? t(RSC.loading) : !model.pages.length ? t(RSC.empty)
          : sortedStickers(model.pages, language).map(row => <Box key={row.id}
            sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <img width={58} height={58} style={{ objectFit: 'contain' }} src={stickerUrl(row.id, true)} alt="" />
            <Box flex={1} minWidth={0}>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere', mb: .75 }}>{row.tags.join(', ') || t(RSC.none)} · {row.count}</Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: .75 }}>
                {row.pages.map(page => <Button key={page} variant="outlined" size="small" aria-label={t(RSC.page, { page })}
                  sx={{ minWidth: 34, py: .25, fontVariantNumeric: 'tabular-nums' }}
                  onClick={() => openViewer({ folder: book.folder, filename: book.filename, driveFileId: book.driveFileId, page })}>{page}</Button>)}
              </Box>
            </Box>
          </Box>)}
      </DialogContent>
    </Dialog>}
  </>;
}
