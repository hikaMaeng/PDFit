import { PopupDialog } from '@pdfit/pdfit/client/shared';
import { useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  Alert, Box, Button, DialogActions, DialogContent, DialogContentText, DialogTitle, Divider, Stack, TextField, Typography,
} from '@mui/material';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { AuthRequestError, changePassword, deleteAccount, signOut } from '../../auth/api';
import { accountAction } from '../../auth/model';
import { accountErrorKey, accountText, RSC } from '../../auth/resource';
import { activeSession, finishAccountDeletion, leaveAccount, notifySessionChanged } from '../../auth/scope';

async function withActiveSession(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof AuthRequestError && (error.code === 'UNAUTHENTICATED' || error.code === 'ACCOUNT_MISMATCH')) {
      leaveAccount();
    }
    throw error;
  }
}

function signedOut(): void {
  notifySessionChanged();
  leaveAccount();
}

export default function AccountTab() {
  const { language } = usePdfitI18n();
  const t = (key: Parameters<typeof accountText>[1]) => accountText(language, key);
  useSyncExternalStore(accountAction.subscribe, accountAction.getVersion, accountAction.getVersion);
  const { accountId, email } = activeSession();
  const { pending, error, changed } = accountAction;
  const [deleteOpen, setDeleteOpen] = useState(false);

  const submitPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void accountAction.run(() => withActiveSession(async () => {
      await changePassword(accountId, String(values.get('currentPassword')), String(values.get('newPassword')));
      form.reset();
    }), true);
  };
  const submitDeletion = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get('password'));
    void accountAction.run(() => withActiveSession(async () => {
      await deleteAccount(accountId, password);
      await finishAccountDeletion(accountId);
    }));
  };
  const onSignOut = () => void accountAction.run(() => withActiveSession(async () => {
    await signOut(accountId);
    signedOut();
  }));
  const closeDelete = () => {
    if (pending) return;
    accountAction.clear();
    setDeleteOpen(false);
  };

  return <Stack spacing={3} sx={{ maxWidth: 560 }}>
    <Box component="dl" sx={{ m: 0 }}>
      <Typography component="dt" color="text.secondary" fontSize="0.9rem">{t(RSC.ACCOUNT_ENTRY_EMAIL)}</Typography>
      <Typography component="dd" sx={{ m: 0, overflowWrap: 'anywhere', fontWeight: 650 }}>{email}</Typography>
    </Box>
    <Divider />
    <Stack component="form" aria-label={t(RSC.ACCOUNT_SETTINGS_CHANGE_PASSWORD)} spacing={1.5} onSubmit={submitPassword} aria-busy={pending}>
      <TextField name="currentPassword" label={t(RSC.ACCOUNT_ENTRY_CURRENT_PASSWORD)} type="password" autoComplete="current-password"
        required disabled={pending} />
      <TextField name="newPassword" label={t(RSC.ACCOUNT_ENTRY_NEW_PASSWORD)} type="password" autoComplete="new-password"
        helperText={t(RSC.ACCOUNT_ENTRY_PASSWORD_REQUIREMENT)} inputProps={{ minLength: 12 }} required disabled={pending} />
      <Button type="submit" variant="contained" disabled={pending} sx={{ alignSelf: 'flex-start' }}>{t(RSC.ACCOUNT_SETTINGS_CHANGE_PASSWORD)}</Button>
    </Stack>
    {changed && <Alert severity="success" role="status">{t(RSC.ACCOUNT_SETTINGS_UPDATED)}</Alert>}
    {!deleteOpen && error && <DismissibleAlert severity="error">{t(accountErrorKey(error))}</DismissibleAlert>}
    <Divider />
    <Stack direction="row" flexWrap="wrap" spacing={1}>
      <Button variant="outlined" disabled={pending} onClick={onSignOut}>{t(RSC.ACCOUNT_SETTINGS_SIGN_OUT)}</Button>
      <Button color="error" disabled={pending} onClick={() => {
        accountAction.clear();
        setDeleteOpen(true);
      }}>{t(RSC.ACCOUNT_SETTINGS_DELETE)}</Button>
    </Stack>
    <PopupDialog open={deleteOpen} onClose={closeDelete} aria-labelledby="delete-account-title" aria-describedby="delete-account-notice" fullWidth maxWidth="xs">
      <DialogTitle id="delete-account-title">{t(RSC.ACCOUNT_SETTINGS_DELETE)}</DialogTitle>
      <Box component="form" onSubmit={submitDeletion} aria-busy={pending}>
        <DialogContent>
          <Stack spacing={2}>
            <DialogContentText id="delete-account-notice">{t(RSC.ACCOUNT_SETTINGS_DELETE_NOTICE)}</DialogContentText>
            <TextField autoFocus name="password" label={t(RSC.ACCOUNT_ENTRY_CURRENT_PASSWORD)} type="password"
              autoComplete="current-password" required disabled={pending} />
            {error && <DismissibleAlert severity="error">{t(accountErrorKey(error))}</DismissibleAlert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button type="button" disabled={pending} onClick={closeDelete}>{t(RSC.ACCOUNT_SETTINGS_CANCEL)}</Button>
          <Button type="submit" color="error" variant="contained" disabled={pending}>{t(RSC.ACCOUNT_SETTINGS_DELETE)}</Button>
        </DialogActions>
      </Box>
    </PopupDialog>
  </Stack>;
}
