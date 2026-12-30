import { PopupDialog } from '../viewer-popup/Popup.js';
import { Button, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { COMMENT as R } from './resource.js';

export function UnpublishDialog({ title, onCancel, onConfirm }: {
  title?: string; onCancel: () => void; onConfirm: () => void;
}) {
  const { t } = usePdfitI18n();
  return <PopupDialog open onClose={onCancel} onKeyDown={event => event.stopPropagation()}>
    <DialogTitle sx={{ overflowWrap: 'anywhere' }}>{title || t(R.UNPUBLISH)}</DialogTitle>
    <DialogContent><DialogContentText>{t(R.UNPUBLISH_CONFIRM)}</DialogContentText></DialogContent>
    <DialogActions>
      <Button autoFocus onClick={onCancel}>{t('cancel')}</Button>
      <Button color="error" variant="contained" onClick={onConfirm}>{t(R.UNPUBLISH)}</Button>
    </DialogActions>
  </PopupDialog>;
}
