import { memo, useEffect, useMemo, useSyncExternalStore } from 'react';
import { Alert, Box, Button, DialogActions, DialogContent, DialogTitle, Divider, LinearProgress, Paper, Stack, TextField, Typography } from '@mui/material';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import { PopupDialog } from '@pdfit/pdfit/client/shared';
import { usePdfitI18n } from '@pdfit/pdfit/client/service';
import { TOKEN_DAYS, TOKEN_NAME_LIMIT } from '@pdfit/pdfit/common/protocol/library-api';
import { ApiSettings } from './model';
import { apiText, RSC } from './resource';
import { ApiReference } from './ApiReference';

const Tokens = memo(function Tokens() {
  const { language, t } = usePdfitI18n();
  const text = (key: RSC) => apiText(language, key);
  const model = useMemo(() => new ApiSettings(), []);
  useSyncExternalStore(model.subscribe, model.getVersion);
  useEffect(() => { void model.load(); }, [model]);
  const { issued, removing, tokens, busy } = model;
  return <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
    <Stack gap={1.5}>
      <Typography variant="h6">{text(RSC.SETTINGS_API_TITLE_TEXT)}</Typography>
      <Typography variant="body2" color="text.secondary">
        {text(RSC.SETTINGS_API_SCOPE_MESSAGE).replace('{days}', String(TOKEN_DAYS))}
      </Typography>
      {issued ? <Alert severity="success" sx={{ '& .MuiAlert-message': { minWidth: 0, width: '100%' } }}>
        <bdi>{issued.info.name}</bdi> · {text(RSC.SETTINGS_API_ONCE_MESSAGE)}
        <TextField fullWidth size="small" value={issued.token} sx={{ my: 1 }} InputProps={{ readOnly: true }}
          inputProps={{ dir: 'ltr', 'aria-label': text(RSC.SETTINGS_API_TITLE_TEXT) }} onFocus={e => e.target.select()} />
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Button disabled={busy} startIcon={<ContentCopyOutlinedIcon />} variant="outlined" onClick={() => void model.copy()}>
            {text(model.copied ? RSC.SETTINGS_API_COPIED_STATUS : RSC.SETTINGS_API_COPY_BUTTON)}
          </Button>
          <Button disabled={busy} onClick={() => void model.verify()}>{text(RSC.SETTINGS_API_VERIFY_BUTTON)}</Button>
          <Button disabled={busy} onClick={() => model.dismiss()}>{t('close')}</Button>
        </Stack>
        {model.verified && <Typography role="status" variant="body2" mt={1}>{text(RSC.SETTINGS_API_SUCCESS_STATUS)}</Typography>}
      </Alert> : <Stack component="form" direction="row" gap={1} flexWrap="wrap" onSubmit={e => {
        e.preventDefault();
        void model.issue(String(new FormData(e.currentTarget).get('name')).trim());
      }}>
        <TextField size="small" name="name" label={text(RSC.SETTINGS_API_NAME_LABEL)} required autoComplete="off"
          disabled={busy || !tokens} inputProps={{ maxLength: TOKEN_NAME_LIMIT, pattern: '.*\\S.*' }} />
        <Button type="submit" variant="contained" disabled={!tokens || busy}>{text(RSC.SETTINGS_API_ISSUE_BUTTON)}</Button>
      </Stack>}
      {busy && <LinearProgress />}
      {model.failed && <Alert severity="error" action={<Button onClick={() => void model.load()}>{t('retry')}</Button>}>
        {text(RSC.SETTINGS_API_FAILED_ALERT)}</Alert>}
      {tokens?.length === 0 && <Typography color="text.secondary" variant="body2">{text(RSC.SETTINGS_API_EMPTY_MESSAGE)}</Typography>}
      {tokens?.map(token => <Box key={token.id}>
        <Divider sx={{ mb: 1 }} />
        <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
          <Box flex={1} minWidth={130}>
            <Typography fontWeight={600} sx={{ overflowWrap: 'anywhere' }}><bdi>{token.name}</bdi></Typography>
            <Typography color="text.secondary" variant="caption">
              {new Date(token.createdAt).toLocaleString(language)} · {text(RSC.SETTINGS_API_EXPIRES_TEXT)} {new Date(token.expiresAt).toLocaleDateString(language)}
            </Typography>
          </Box>
          <Button disabled={busy} color="error" onClick={() => model.confirm(token)}>{text(RSC.SETTINGS_API_REVOKE_BUTTON)}</Button>
        </Stack>
      </Box>)}
    </Stack>
    {removing && <PopupDialog open onClose={() => model.confirm()} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ overflowWrap: 'anywhere' }}>{text(RSC.SETTINGS_API_REVOKE_BUTTON)} · <bdi>{removing.name}</bdi></DialogTitle>
      <DialogContent>{text(RSC.SETTINGS_API_CONFIRM_MESSAGE)}</DialogContent>
      <DialogActions>
        <Button onClick={() => model.confirm()}>{t('cancel')}</Button>
        <Button color="error" variant="contained" onClick={() => void model.revoke()}>{text(RSC.SETTINGS_API_REVOKE_BUTTON)}</Button>
      </DialogActions>
    </PopupDialog>}
  </Paper>;
});

export default function ApiTab() {
  return <Stack gap={3} maxWidth={960}><Tokens /><ApiReference /></Stack>;
}
