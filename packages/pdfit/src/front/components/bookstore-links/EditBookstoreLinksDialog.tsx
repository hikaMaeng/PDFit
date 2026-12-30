import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { useId, useState, type FormEvent } from 'react';
import { Button, CircularProgress, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField } from '@mui/material';
import { BOOKSTORES, normalizeBookstoreProductUrl, type Bookstore, type BookstoreMatches } from '../../../common/protocol/bookstore-links/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { bookstoreLinksModel } from './model.js';
import { BOOKSTORE_LINK, BOOKSTORE_NAME } from './resource.js';

export function EditBookstoreLinksDialog({ url, matches, onClose }: {
  url: string; matches: BookstoreMatches | null | undefined; onClose: () => void;
}) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  const helpId = useId();
  const [initial, setInitial] = useState(matches);
  const [invalid, setInvalid] = useState<Bookstore[]>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Keep the starting values stable while background results continue to arrive.
  if (initial === undefined && matches !== undefined) setInitial(matches);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !initial) return;
    const fields = new FormData(event.currentTarget);
    const changes: BookstoreMatches = {};
    const errors: Bookstore[] = [];
    for (const store of BOOKSTORES) {
      const value = String(fields.get(store) ?? '').trim();
      if (value === (initial[store] ?? '')) continue;
      const link = value ? normalizeBookstoreProductUrl(store, value) : null;
      if (link === undefined) errors.push(store);
      else changes[store] = link;
    }
    setInvalid(errors);
    setFailed(false);
    if (errors.length) return;
    if (!Object.keys(changes).length) { onClose(); return; }
    setSaving(true);
    try {
      await bookstoreLinksModel.save(url, changes);
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  return <PopupDialog open fullWidth maxWidth="xs" onClose={saving ? undefined : onClose}
    aria-labelledby={titleId} aria-describedby={helpId}>
    <form onSubmit={save}>
      <DialogTitle id={titleId}>{t(BOOKSTORE_LINK.EDIT)}</DialogTitle>
      <DialogContent>
        <DialogContentText id={helpId}>{t(BOOKSTORE_LINK.EDIT_HELP)}</DialogContentText>
        {initial === undefined && <CircularProgress size={24} aria-label={t('loading')} />}
        {initial === null && <DismissibleAlert severity="error">{t(BOOKSTORE_LINK.LOAD_FAILED)}</DismissibleAlert>}
        {initial && BOOKSTORES.map((store, index) => <TextField key={store} name={store} label={t(BOOKSTORE_NAME[store])}
          defaultValue={initial[store] ?? ''} autoFocus={index === 0} fullWidth margin="dense" disabled={saving}
          error={invalid.includes(store)} helperText={invalid.includes(store) ? <DismissibleAlert compact>{t(BOOKSTORE_LINK.INVALID)}</DismissibleAlert> : undefined}
          inputProps={{ inputMode: 'url', maxLength: 2048 }} />)}
        {failed && <DismissibleAlert severity="error">{t(BOOKSTORE_LINK.SAVE_FAILED)}</DismissibleAlert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>{t('cancel')}</Button>
        <Button type="submit" variant="contained" disabled={saving || !initial}>{t('save')}</Button>
      </DialogActions>
    </form>
  </PopupDialog>;
}
