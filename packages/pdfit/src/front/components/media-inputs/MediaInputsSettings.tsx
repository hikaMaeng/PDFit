import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { mediaIssue, type MediaIssue } from '../../model/media-inputs/devices.js';
import { mediaInputSettings, type MediaInputSettings } from '../../model/media-inputs/settings.js';
import { RSC } from './resource.js';

export const mediaIssueKey: Record<MediaIssue, RSC> = {
  https: RSC.SETTINGS_MEDIA_HTTPS_ALERT,
  unsupported: RSC.SETTINGS_MEDIA_UNSUPPORTED_ALERT,
  denied: RSC.SETTINGS_MEDIA_DENIED_ALERT,
  unavailable: RSC.SETTINGS_MEDIA_UNAVAILABLE_ALERT,
  failed: RSC.SETTINGS_MEDIA_FAILED_ALERT,
};

function InputRow({ model, labelKey }: { model: MediaInputSettings; labelKey: RSC }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  useEffect(() => {
    const devices = navigator.mediaDevices;
    void model.refresh();
    devices.addEventListener('devicechange', model.refresh);
    return () => devices.removeEventListener('devicechange', model.refresh);
  }, [model]);
  const { deviceId, devices, status } = model;
  const label = t(labelKey);
  return <Stack spacing={1}>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <TextField select id={`media-input-${model.input}`} size="small" fullWidth label={label} value={deviceId}
        disabled={status === 'checking'} onChange={(event) => model.select(event.target.value)}>
        <MenuItem value="">{t(RSC.SETTINGS_MEDIA_DEFAULT_TEXT)}</MenuItem>
        {deviceId && !devices.some((device) => device.deviceId === deviceId)
          && <MenuItem value={deviceId}>{t(RSC.SETTINGS_MEDIA_MISSING_TEXT)}</MenuItem>}
        {devices.map((device) => <MenuItem key={device.deviceId} value={device.deviceId}>{device.label}</MenuItem>)}
      </TextField>
      <Button variant="outlined" sx={{ flexShrink: 0 }} disabled={status === 'checking'}
        onClick={() => void model.verify()}>{t(RSC.SETTINGS_MEDIA_VERIFY_BUTTON, { device: label })}</Button>
    </Stack>
    {status === 'checking' && <Typography role="status" variant="body2">{t(RSC.SETTINGS_MEDIA_CHECKING_STATUS)}</Typography>}
    {status === 'ready' && <Typography role="status" variant="body2">{t(RSC.SETTINGS_MEDIA_READY_STATUS)}</Typography>}
    {status && status !== 'ready' && status !== 'checking' && <Alert severity="warning">{t(mediaIssueKey[status])}</Alert>}
  </Stack>;
}

export function MediaInputsSettings() {
  const { t } = usePdfitI18n();
  const issue = mediaIssue();
  return <Box sx={{ maxWidth: 600 }}>
    {issue ? <Alert severity="info">{t(mediaIssueKey[issue])}</Alert> : <Stack spacing={2}>
      <InputRow model={mediaInputSettings.camera} labelKey={RSC.SETTINGS_MEDIA_CAMERA_LABEL} />
      <InputRow model={mediaInputSettings.microphone} labelKey={RSC.SETTINGS_MEDIA_MICROPHONE_LABEL} />
      <Typography variant="body2" color="text.secondary">{t(RSC.SETTINGS_MEDIA_MICROPHONE_MESSAGE)}</Typography>
    </Stack>}
  </Box>;
}
