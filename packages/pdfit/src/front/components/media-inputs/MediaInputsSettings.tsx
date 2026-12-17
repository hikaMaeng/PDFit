import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useSyncExternalStore } from 'react';
import { Box, Button, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { GestureBindingsSettings } from './GestureBindingsSettings.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { mediaIssue } from '../../model/media-inputs/devices.js';
import { mediaInputSettings, type MediaInputSettings } from '../../model/media-inputs/settings.js';
import { mediaIssueKey, RSC } from './resource.js';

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
        InputLabelProps={{ shrink: true }} SelectProps={{ displayEmpty: true }}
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
    {status && status !== 'ready' && status !== 'checking' && <DismissibleAlert severity="warning">{t(mediaIssueKey[status])}</DismissibleAlert>}
  </Stack>;
}

export function MediaInputsSettings() {
  const { t } = usePdfitI18n();
  const issue = mediaIssue();
  return <Box sx={{ maxWidth: 850 }}>
    <Stack spacing={2}>
      {issue ? <DismissibleAlert severity="info">{t(mediaIssueKey[issue])}</DismissibleAlert> : <Stack spacing={2} sx={{ maxWidth: 600 }}>
        <InputRow model={mediaInputSettings.camera} labelKey={RSC.SETTINGS_MEDIA_CAMERA_LABEL} />
        <InputRow model={mediaInputSettings.microphone} labelKey={RSC.SETTINGS_MEDIA_MICROPHONE_LABEL} />
        <Typography variant="body2" color="text.secondary">{t(RSC.SETTINGS_MEDIA_MICROPHONE_MESSAGE)}</Typography>
      </Stack>}
      <Divider />
      <GestureBindingsSettings />
    </Stack>
  </Box>;
}
