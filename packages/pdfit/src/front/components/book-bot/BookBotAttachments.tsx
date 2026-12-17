import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Badge, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import AddPhotoAlternateOutlinedIcon from '@mui/icons-material/AddPhotoAlternateOutlined';
import CloseIcon from '@mui/icons-material/Close';
import { BOOK_BOT_IMAGE_TYPES } from '../../../common/protocol/book-bot/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { BookBotSessionModel } from './sessionModel.js';
import { BOT } from './resource.js';

export function imagesFromPaste(data: DataTransfer) {
  const items = Array.from(data.items).filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile()).filter((file) => file !== null);
  return items.length ? items : Array.from(data.files).filter((file) => file.type.startsWith('image/'));
}

export const BookBotAttachments = memo(function BookBotAttachments({ model, disabled }: { model: BookBotSessionModel; disabled: boolean }) {
  useSyncExternalStore(model.subscribe, model.getControlsVersion, model.getControlsVersion);
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const close = () => setOpen(false);
  return <>
    <Tooltip title={t(BOT.IMAGES)}>
      <span><IconButton type="button" size="small" aria-label={t(BOT.IMAGES)} aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>
        <Badge badgeContent={model.images.length} color="primary"><AddPhotoAlternateOutlinedIcon fontSize="small" /></Badge>
      </IconButton></span>
    </Tooltip>
    <Dialog open={open} onClose={close} aria-labelledby={titleId} fullWidth maxWidth="xs"
      onKeyDown={(event) => event.stopPropagation()}
      onPaste={(event) => {
        const files = imagesFromPaste(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        void model.addImages(files);
      }}>
      <DialogTitle id={titleId}>{t(BOT.IMAGES)}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Typography variant="body2" color="text.secondary">{t(BOT.IMAGE_HINT)}</Typography>
          {model.imageError && <DismissibleAlert onDismiss={model.dismissImageError} severity="error">{t(BOT.IMAGE_ERROR)}</DismissibleAlert>}
          {model.images.map(({ name, mimeType, base64 }, index) => <Stack key={index} direction="row" spacing={1.25} alignItems="center">
            <Box component="img" alt={name} src={`data:${mimeType};base64,${base64}`} sx={{ width: 72, height: 52, borderRadius: 1, objectFit: 'contain', bgcolor: 'action.hover' }} />
            <Typography variant="body2" noWrap dir="auto" sx={{ flex: 1 }}>{name}</Typography>
            <IconButton type="button" aria-label={t(BOT.REMOVE_IMAGE, { name })} disabled={model.readingImages} onClick={() => model.removeImage(index)}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Stack>)}
          <input ref={input} type="file" accept={BOOK_BOT_IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => {
            void model.addImages(Array.from(event.target.files ?? []));
            event.target.value = '';
          }} />
          <Button type="button" variant="outlined" disabled={model.readingImages} onClick={() => input.current?.click()}>{t(BOT.PICK_IMAGES)}</Button>
        </Stack>
      </DialogContent>
      <DialogActions><Button type="button" onClick={close}>{t(BOT.DONE)}</Button></DialogActions>
    </Dialog>
  </>;
});
