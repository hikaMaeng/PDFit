import { useEffect, useId, useRef, useState } from 'react';
import { CircularProgress, Dialog, DialogContent, DialogTitle, List, ListItem, ListItemButton, ListItemText, Typography } from '@mui/material';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import {
  parseShareBooksResponse, parseShareRecipients, SHARE_RECIPIENTS, type ShareRecipient, type ShareSource,
} from '@pdfit/pdfit/common/protocol/book-sharing';
import { changeShare, readShare, ShareRequestError } from './api';

export default function ShareRecipientDialog({ source, onClose }: { source: ShareSource; onClose: () => void }) {
  const { language } = usePdfitI18n();
  const korean = language === 'ko';
  const title = useId();
  const submitting = useRef(false);
  const [accounts, setAccounts] = useState<ShareRecipient[] | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    void readShare(SHARE_RECIPIENTS, parseShareRecipients, abort.signal)
      .then(({ accounts }) => { if (!abort.signal.aborted) setAccounts(accounts); })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, []);

  async function share(recipient: ShareRecipient) {
    if (submitting.current) return;
    submitting.current = true;
    setFailed(false);
    setSending(true);
    try {
      const result = await changeShare('', 'POST', { ...source, recipient: recipient.id });
      if (!parseShareBooksResponse(await result.json())) throw new ShareRequestError('SHARE_FAILED');
      onClose();
    } catch {
      setFailed(true);
      setSending(false);
      submitting.current = false;
    }
  }

  return <Dialog open fullWidth maxWidth="xs" aria-labelledby={title} onClose={sending ? undefined : onClose}>
    <DialogTitle id={title}>{korean ? '공유할 계정 선택' : 'Choose an account'}</DialogTitle>
    <DialogContent dividers aria-busy={sending || (!accounts && !failed)}>
      {failed && <DismissibleAlert severity="error">{korean ? '공유하지 못했습니다.' : 'Could not share.'}</DismissibleAlert>}
      {!accounts && !failed && <CircularProgress size={24} />}
      {accounts?.length === 0 && <Typography color="text.secondary">
        {korean ? '공유할 다른 계정이 없습니다.' : 'There are no other accounts.'}
      </Typography>}
      <List dense disablePadding>
        {accounts?.map(account => <ListItem key={account.id} disablePadding>
          <ListItemButton disabled={sending} onClick={() => { void share(account); }}>
            <ListItemText primary={account.email} primaryTypographyProps={{ dir: 'ltr', sx: { overflowWrap: 'anywhere' } }} />
          </ListItemButton>
        </ListItem>)}
      </List>
    </DialogContent>
  </Dialog>;
}
