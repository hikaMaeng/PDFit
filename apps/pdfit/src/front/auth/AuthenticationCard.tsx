import { useSyncExternalStore, type FormEvent } from 'react';
import { Alert, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import type { PdfitLanguage } from '@pdfit/pdfit/front/model/languagePreference';
import { signIn, signUp } from './api';
import { entryAction } from './model';
import { safeReturnPath } from './path';
import { accountErrorKey, accountText, RSC } from './resource';
import { notifySessionChanged } from './scope';

export default function AuthenticationCard({ language }: { language: PdfitLanguage }) {
  const t = (key: Parameters<typeof accountText>[1]) => accountText(language, key);
  useSyncExternalStore(entryAction.subscribe, entryAction.getVersion, entryAction.getVersion);
  const { mode, pending, error } = entryAction;
  const signingIn = mode === 'sign-in';
  const heading = signingIn ? RSC.ACCOUNT_ENTRY_SIGN_IN : RSC.ACCOUNT_ENTRY_SIGN_UP;

  const submitForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const email = String(values.get('email') ?? '').trim();
    const password = String(values.get('password') ?? '');
    const authenticate = signingIn ? signIn : signUp;
    void entryAction.run(async () => {
      const session = await authenticate(email, password);
      form.reset();
      notifySessionChanged();
      window.location.replace(safeReturnPath(new URLSearchParams(window.location.search).get('returnTo'), session.accountId));
    });
  };

  return <Paper component="section" aria-labelledby="account-entry-heading" variant="outlined"
    sx={{ p: { xs: 2.5, md: 3 }, borderRadius: 3, minWidth: 0 }}>
    <Stack spacing={2}>
      <Typography id="account-entry-heading" component="h2" variant="h5" fontWeight={760}>{t(heading)}</Typography>
      {error && <Alert severity="error">{t(accountErrorKey(error))}</Alert>}
      <Stack key={mode} component="form" aria-labelledby="account-entry-heading" onSubmit={submitForm} spacing={1.75} aria-busy={pending}>
        <TextField label={t(RSC.ACCOUNT_ENTRY_EMAIL)} name="email" type="email" autoComplete="username"
          disabled={pending} required fullWidth />
        <TextField label={t(RSC.ACCOUNT_ENTRY_PASSWORD)} name="password" type="password"
          autoComplete={signingIn ? 'current-password' : 'new-password'}
          helperText={signingIn ? undefined : t(RSC.ACCOUNT_ENTRY_PASSWORD_REQUIREMENT)}
          inputProps={signingIn ? undefined : { minLength: 12 }} disabled={pending} required fullWidth />
        <Button type="submit" variant="contained" disabled={pending}>{t(heading)}</Button>
      </Stack>
      <Button type="button" size="small" disabled={pending} onClick={entryAction.toggleMode}>
        {t(signingIn ? RSC.ACCOUNT_ENTRY_SIGN_UP : RSC.ACCOUNT_ENTRY_SIGN_IN)}
      </Button>
    </Stack>
  </Paper>;
}
