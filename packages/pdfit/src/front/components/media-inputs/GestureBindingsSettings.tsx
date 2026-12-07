import { useSyncExternalStore } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import type { PdfitMessageKey } from '../../i18n/messages.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { gestureBindings, VIEWER_GESTURE_COMMANDS, type GestureCommand } from '../../model/media-inputs/gestureBindings.js';
import { HAND_GESTURES, type HandGesture } from '../../model/media-inputs/handGestures.js';
import { RSC } from './resource.js';

const gestureLabels: Record<HandGesture, RSC> = {
  Pointing_Up: RSC.SETTINGS_GESTURES_POINTING_LABEL,
  Victory: RSC.SETTINGS_GESTURES_VICTORY_LABEL,
  Closed_Fist: RSC.SETTINGS_GESTURES_FIST_LABEL,
  Open_Palm: RSC.SETTINGS_GESTURES_PALM_LABEL,
  Thumb_Up: RSC.SETTINGS_GESTURES_THUMBUP_LABEL,
  Thumb_Down: RSC.SETTINGS_GESTURES_THUMBDOWN_LABEL,
  ILoveYou: RSC.SETTINGS_GESTURES_ILOVEYOU_LABEL,
};

const commandLabels: Record<GestureCommand, PdfitMessageKey> = {
  none: RSC.SETTINGS_GESTURES_NONE_TEXT,
  nextPage: 'nextPage',
  previousPage: 'previousPage',
  firstPage: RSC.SETTINGS_GESTURES_FIRST_TEXT,
  lastPage: RSC.SETTINGS_GESTURES_LAST_TEXT,
  zoomIn: 'zoomIn',
  zoomOut: 'zoomOut',
  fitWidth: 'fitWidth',
  fitHeight: 'fitHeight',
};

export function GestureBindingsSettings() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(gestureBindings.subscribe, gestureBindings.getVersion, gestureBindings.getVersion);
  return <Box component="section" id="hand-gesture-bindings" aria-labelledby="hand-gesture-bindings-heading">
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} sx={{ mb: 2 }}>
      <Typography variant="subtitle1" component="h2" id="hand-gesture-bindings-heading">{t(RSC.SETTINGS_GESTURES_TITLE_TEXT)}</Typography>
      <Button size="small" onClick={() => gestureBindings.reset()}>{t(RSC.SETTINGS_GESTURES_RESET_BUTTON)}</Button>
    </Stack>
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' } }}>
      {HAND_GESTURES.map((gesture) => <TextField key={gesture} id={`hand-gesture-${gesture}`} select fullWidth size="small"
        label={t(gestureLabels[gesture])} value={gestureBindings.commandFor(gesture)}
        onChange={(event) => gestureBindings.setCommand(gesture, event.target.value)}>
        {VIEWER_GESTURE_COMMANDS.map((command) => <MenuItem key={command} value={command}>{t(commandLabels[command])}</MenuItem>)}
      </TextField>)}
    </Box>
    {gestureBindings.saveFailed && <Alert severity="warning" sx={{ mt: 2 }}>{t(RSC.SETTINGS_GESTURES_SAVE_ALERT)}</Alert>}
  </Box>;
}
