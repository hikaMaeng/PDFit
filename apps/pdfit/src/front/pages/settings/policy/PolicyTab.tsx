import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Divider, FormControlLabel, LinearProgress, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { usePdfitI18n } from '@pdfit/pdfit/client/service';
import { settingsKeys } from '../resource';
import { PolicyModel } from './model';
import { policyText, type PolicyKey } from './resource';

export default function PolicyTab() {
  const { language, t } = usePdfitI18n();
  const label = (key: PolicyKey) => policyText(language, key);
  const model = useMemo(() => new PolicyModel(), []);
  useSyncExternalStore(model.subscribe, model.getVersion);
  useEffect(() => { void model.sync(); }, [model]);
  if (!model.loaded) return model.status === 'failed'
    ? <Alert severity="error" action={<Button onClick={() => void model.sync()}>{label('retry')}</Button>}>{label('failed')}</Alert>
    : <LinearProgress />;
  const { draft, busy } = model;
  return <Stack spacing={2.5} sx={{ maxWidth: 820, pb: 3 }}>
    <Box>
      <Typography variant="h6">{label('tab')}</Typography>
      <Typography variant="body2" color="text.secondary">{label('scope')}</Typography>
    </Box>
    <TextField multiline minRows={3} maxRows={12} fullWidth label={label('prompt')} disabled={busy}
      value={draft.systemPrompt} inputProps={{ maxLength: 32768, dir: 'auto' }} helperText={label('first')}
      onChange={event => model.edit({ systemPrompt: event.target.value })} />
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField size="small" fullWidth type="number" label={t(settingsKeys.temperature)} disabled={busy}
        placeholder={t(settingsKeys.auto)} InputLabelProps={{ shrink: true }} inputProps={{ min: 0, max: 2, step: 0.1 }}
        value={draft.temperature} onChange={event => model.edit({ temperature: event.target.value })} />
      <TextField select size="small" fullWidth label={t(settingsKeys.reasoning)} disabled={busy}
        SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}
        value={draft.reasoning} onChange={event => model.edit({ reasoning: event.target.value })}>
        <MenuItem value="">{t(settingsKeys.auto)}</MenuItem>
        <MenuItem value="true">{t(settingsKeys.on)}</MenuItem>
        <MenuItem value="false">{t(settingsKeys.off)}</MenuItem>
      </TextField>
    </Stack>
    <Divider />
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} spacing={1} justifyContent="space-between">
        <FormControlLabel control={<Switch checked={draft.suppressHan} disabled={busy}
          onChange={(_, checked) => model.edit({ suppressHan: checked })} />} label={label('han')} />
        <TextField size="small" type="number" label={label('weight')} disabled={busy || !draft.suppressHan}
          value={draft.hanBias} inputProps={{ min: -100, max: -0.01, step: 'any' }}
          onChange={event => model.edit({ hanBias: event.target.value })} />
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{label('languages')}</Typography>
    </Box>
    <TextField fullWidth multiline minRows={2} maxRows={12} label={label('custom')} disabled={busy}
      helperText={label('example')} value={draft.modelBias} inputProps={{ dir: 'ltr', spellCheck: false }}
      onChange={event => model.edit({ modelBias: event.target.value })} />
    {!model.parsed && <Alert severity="warning">{label('invalid')}</Alert>}
    {model.status && <Alert severity={model.status === 'saved' ? 'success' : 'error'}>{label(model.status)}</Alert>}
    <Stack direction="row" spacing={1}>
      <Button variant="contained" disabled={busy || !model.changed || !model.parsed} onClick={() => void model.sync(true)}>{t(settingsKeys.save)}</Button>
      <Button disabled={busy} onClick={() => model.reset()}>{label('reset')}</Button>
    </Stack>
  </Stack>;
}
