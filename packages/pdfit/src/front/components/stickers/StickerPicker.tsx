import { useEffect, useId, useMemo, useSyncExternalStore } from 'react';
import { Alert, Box, Button, ButtonBase, Dialog, DialogContent, DialogTitle, IconButton, TextField, Typography } from '@mui/material';
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined';
import FileUploadOutlinedIcon from '@mui/icons-material/FileUploadOutlined';
import type { Sticker } from '../../../common/protocol/stickers/index.js';
import { stickerUrl } from '../../api/stickers.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { sortedStickers, StickerPickerModel } from '../../model/stickers.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { RSC } from './resource.js';

export function StickerPicker({ onPick, onClose }: { onPick(item: Sticker): boolean; onClose(): void }) {
  const model = useMemo(() => new StickerPickerModel(), []);
  useSyncExternalStore(model.subscribe, model.snapshot);
  useEffect(() => { void model.refresh(); }, [model]);
  const { t, language } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const { busy, editing, failed, offline } = model;
  return <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={title} PaperProps={{ ref: paperRef }}>
    <DialogTitle {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: 1 }}>
      <Typography id={title} component="span" fontWeight={700} flex={1}>{t(RSC.title)}</Typography>
      <ViewerPopupCloseButton onClose={onClose} />
    </DialogTitle>
    <DialogContent>
      {offline && <Alert severity="warning">{t(RSC.offline)}</Alert>}
      {failed && <Alert severity="error" action={!editing && <Button onClick={() => void model.refresh()}>{t(RSC.retry)}</Button>}>{t(RSC.error)}</Alert>}
      {editing ? <Box component="form" onSubmit={event => {
        event.preventDefault();
        const input = new FormData(event.currentTarget).get('tags');
        if (typeof input === 'string') void model.refresh({ id: editing.id, input });
      }} sx={{ display: 'grid', gap: 2, pt: 2 }}>
        <img src={stickerUrl(editing.id, true)} width={96} height={96} alt="" style={{ justifySelf: 'center', objectFit: 'contain' }} />
        <TextField autoFocus name="tags" label={t(RSC.tags)} defaultValue={editing.tags?.join(', ')} />
        <Box sx={{ display: 'flex', justifyContent: 'end', gap: 1 }}>
          <Button disabled={busy} onClick={() => model.edit(null)}>{t(RSC.cancel)}</Button>
          <Button disabled={busy} type="submit" variant="contained">{t(RSC.save)}</Button>
        </Box>
      </Box> : <>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, my: 1 }}>
          <Button component="label" startIcon={<FileUploadOutlinedIcon />} disabled={busy} variant="outlined">
            {t(RSC.upload)}
            <input hidden type="file" accept="image/png,.png" onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void model.refresh(file);
            }} />
          </Button>
          <Typography variant="caption" color="text.secondary">{'PNG · 5 MiB · 4096 × 4096'}</Typography>
        </Box>
        <Typography variant="body2" color="text.secondary" mb={1.5}>{t(RSC.hint)}</Typography>
        {busy ? t(RSC.loading) : !model.items.length && t(RSC.empty)}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(112px,1fr))', gap: 1 }}>
          {sortedStickers(model.items, language).map((item, index) => {
            const group = t(item.id.startsWith('private-') ? RSC.personal : RSC.common);
            const tags = item.tags.join(', ') || t(RSC.none);
            return <Box key={item.id} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 2, minWidth: 0 }}>
              <ButtonBase disabled={busy} title={group} aria-label={group + ' ' + (index + 1) + ' · ' + tags}
                sx={{ width: '100%', height: 92, borderRadius: 2, '&:hover, &:focus-visible': { bgcolor: 'action.hover' } }}
                onClick={event => {
                  const image = event.currentTarget.querySelector('img');
                  if (!image?.naturalWidth || !onPick(item)) { model.failed = true; model.changed(); }
                }}>
                <img src={stickerUrl(item.id, true)} alt="" loading="lazy" draggable={false} width={74} height={74} style={{ objectFit: 'contain' }} />
              </ButtonBase>
              <Box sx={{ display: 'flex', alignItems: 'center', pl: 1 }}>
                <Typography noWrap flex={1} title={tags} variant="caption">{tags}</Typography>
                <IconButton size="small" disabled={busy} title={t(RSC.manage)} aria-label={t(RSC.manage) + ' ' + (index + 1)} onClick={() => model.edit(item)}>
                  <LocalOfferOutlinedIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </Box>
            </Box>;
          })}
        </Box>
      </>}
    </DialogContent>
  </Dialog>;
}
