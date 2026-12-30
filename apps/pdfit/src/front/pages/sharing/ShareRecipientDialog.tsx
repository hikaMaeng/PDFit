import { PopupDialog } from '@pdfit/pdfit/client/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, CircularProgress, DialogActions, DialogContent, DialogTitle, List, ListItem, ListItemButton, ListItemText, Typography } from '@mui/material';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import {
  parseShareBooksResponse, parseShareRecipients, SHARE_RECIPIENTS, type BookGrant, type ShareRecipient, type ShareSource,
} from '@pdfit/pdfit/common/protocol/book-sharing';
import { SHARING } from './resource';
import { changeShare, readShare, ShareRequestError } from './api';

type Props = { source: ShareSource; grants?: BookGrant[]; onClose: () => void };

export default function ShareRecipientDialog({ source, grants = [], onClose }: Props) {
  const { language, t } = usePdfitI18n();
  const [adding, setAdding] = useState(false);
  const managing = grants.length > 0 && !adding;
  const korean = language === 'ko';
  const title = useId();
  const submitting = useRef(false);
  const [accounts, setAccounts] = useState<ShareRecipient[] | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (managing) return;
    const abort = new AbortController();
    void readShare(SHARE_RECIPIENTS, parseShareRecipients, abort.signal)
      .then(({ accounts }) => { if (!abort.signal.aborted) setAccounts(accounts); })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [managing]);

  const available = accounts?.filter(account => !grants.some(grant => grant.id === account.id));

  async function submit(recipient: ShareRecipient | BookGrant) {
    if (submitting.current) return;
    submitting.current = true;
    setFailed(false);
    setSending(true);
    try {
      if ('grantId' in recipient) {
        await changeShare('/grants/' + recipient.grantId, 'DELETE');
      } else {
        const result = await changeShare('', 'POST', { ...source, recipient: recipient.id });
        if (!parseShareBooksResponse(await result.json())) throw new ShareRequestError('SHARE_FAILED');
      }
      onClose();
    } catch {
      setFailed(true);
      setSending(false);
      submitting.current = false;
    }
  }

  return <PopupDialog open fullWidth maxWidth="xs" aria-labelledby={title} onClose={sending ? undefined : onClose}>
    <DialogTitle id={title}>{managing ? t(SHARING.REVOKE) : korean ? '공유할 계정 선택' : 'Choose an account'}</DialogTitle>
    <DialogContent dividers aria-busy={sending || (!managing && !accounts && !failed)}>
      {failed && <DismissibleAlert severity="error">{t(SHARING.FAILED)}</DismissibleAlert>}
      {managing && <>
        {source.kind === 'book' && <Typography translate="no" sx={{ overflowWrap: 'anywhere' }}>{source.filename}</Typography>}
        <List dense disablePadding>
          {grants.map(grant => <ListItem key={grant.grantId} disableGutters>
            <ListItemText primary={grant.email} primaryTypographyProps={{ dir: 'ltr', sx: { overflowWrap: 'anywhere' } }} />
            <Button color="error" disabled={sending} onClick={() => { void submit(grant); }}
              sx={{ flexShrink: 0 }}>{t(SHARING.REVOKE)}</Button>
          </ListItem>)}
        </List>
      </>}
      {!managing && !accounts && !failed && <CircularProgress size={24} />}
      {available?.length === 0 && <Typography color="text.secondary">
        {korean ? '공유할 다른 계정이 없습니다.' : 'There are no other accounts.'}
      </Typography>}
      <List dense disablePadding>
        {available?.map(account => <ListItem key={account.id} disablePadding>
          <ListItemButton disabled={sending} onClick={() => { void submit(account); }}>
            <ListItemText primary={account.email} primaryTypographyProps={{ dir: 'ltr', sx: { overflowWrap: 'anywhere' } }} />
          </ListItemButton>
        </ListItem>)}
      </List>
    </DialogContent>
    <DialogActions>
      {managing && <Button disabled={sending} onClick={() => { setFailed(false); setAdding(true); }}>{t(SHARING.ADD)}</Button>}
      <Button disabled={sending} onClick={onClose}>{t('cancel')}</Button>
    </DialogActions>
  </PopupDialog>;
}
