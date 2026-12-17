import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Box, Button, Checkbox, Chip, Divider, FormControlLabel, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import type { PdfitMessageKey } from '../../i18n/messages.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { DEFAULT_GESTURE_INTERVAL_MS, gestureBindings, positiveInterval, VIEWER_GESTURE_COMMANDS, type GestureCommand,
  type GestureRule, type GestureTrigger } from '../../model/media-inputs/gestureBindings.js';
import { FINGERS, GESTURE_TARGETS, TARGET_ACTIONS, isFingerTarget, newCondition, type Finger,
  type GestureAction, type GestureCondition, type GestureTarget } from '../../model/media-inputs/gestureRules.js';
import { GestureTestSession } from '../../viewer/hand-gestures/GestureTestSession.js';
import { RSC as ViewerRsc } from '../../viewer/hand-gestures/resource.js';
import { mediaIssueKey, RSC } from './resource.js';

const targetLabels: Record<GestureTarget, RSC> = {
  leftFingers: RSC.GESTURES_LEFT_FINGERS, rightFingers: RSC.GESTURES_RIGHT_FINGERS,
  leftHand: RSC.GESTURES_LEFT_HAND, rightHand: RSC.GESTURES_RIGHT_HAND, head: RSC.GESTURES_HEAD,
  mouth: RSC.GESTURES_MOUTH, leftEye: RSC.GESTURES_LEFT_EYE, rightEye: RSC.GESTURES_RIGHT_EYE,
  handPose: RSC.GESTURES_HAND_POSE,
};

const fingerLabels: Record<Finger, RSC> = {
  thumb: RSC.GESTURES_THUMB, index: RSC.GESTURES_INDEX, middle: RSC.GESTURES_MIDDLE,
  ring: RSC.GESTURES_RING, pinky: RSC.GESTURES_PINKY,
};

const actionLabels: Record<GestureAction, RSC> = {
  extend: RSC.GESTURES_EXTEND, fold: RSC.GESTURES_FOLD,
  showPalm: RSC.GESTURES_SHOW_PALM, showBack: RSC.GESTURES_SHOW_BACK,
  nod: RSC.GESTURES_NOD, shake: RSC.GESTURES_SHAKE,
  tiltLeft: RSC.GESTURES_TILT_LEFT, tiltRight: RSC.GESTURES_TILT_RIGHT,
  mouthOpen: RSC.GESTURES_MOUTH_OPEN, mouthClosed: RSC.GESTURES_MOUTH_CLOSED,
  smile: RSC.GESTURES_SMILE, pucker: RSC.GESTURES_PUCKER,
  blink: RSC.GESTURES_BLINK, lookLeft: RSC.GESTURES_LOOK_LEFT, lookRight: RSC.GESTURES_LOOK_RIGHT,
  lookUp: RSC.GESTURES_LOOK_UP, lookDown: RSC.GESTURES_LOOK_DOWN,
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

function ConditionFields({ id, condition, update, remove }: {
  id: string;
  condition: GestureCondition;
  update: (condition: GestureCondition) => void;
  remove?: () => void;
}) {
  const { t } = usePdfitI18n();
  const hasFinger = isFingerTarget(condition.target);
  return <Box sx={{ display: 'grid', alignItems: 'center', gap: 1,
    gridTemplateColumns: { xs: '1fr', md: hasFinger ? 'repeat(3, minmax(0, 1fr)) auto' : 'repeat(2, minmax(0, 1fr)) auto' } }}>
    <TextField select size="small" id={`${id}-target`} value={condition.target} label={t(RSC.GESTURES_BUILDER_TARGET)}
      onChange={(event) => update(newCondition(event.target.value as GestureTarget))}>
      {GESTURE_TARGETS.map((target) => <MenuItem key={target} value={target}>{t(targetLabels[target])}</MenuItem>)}
    </TextField>
    {hasFinger && <TextField select size="small" id={`${id}-finger`} value={condition.finger}
      label={t(RSC.GESTURES_BUILDER_FINGER)} onChange={(event) => update({ ...condition, finger: event.target.value as Finger })}>
      {FINGERS.map((finger) => <MenuItem key={finger} value={finger}>{t(fingerLabels[finger])}</MenuItem>)}
    </TextField>}
    <TextField select size="small" id={`${id}-action`} value={condition.action} label={t(RSC.GESTURES_BUILDER_ACTION)}
      onChange={(event) => update({ ...condition, action: event.target.value as GestureAction })}>
      {TARGET_ACTIONS[condition.target].map((action) => <MenuItem key={action} value={action}>{t(actionLabels[action])}</MenuItem>)}
    </TextField>
    {remove && <Button size="small" onClick={remove}>{t(RSC.GESTURES_BUILDER_DELETE_CONDITION)}</Button>}
  </Box>;
}

function GestureEditor({ rule, number, testing }: { rule: GestureRule; number: number; testing: GestureTestSession }) {
  const { t } = usePdfitI18n();
  const id = `gesture-${rule.id}`;
  const update = (change: (current: GestureRule) => GestureRule) => gestureBindings.update(rule.id, change);
  return <Paper variant="outlined" role="group" aria-label={t(RSC.GESTURES_BUILDER_GROUP, { number: String(number) })} sx={{ p: 2 }}>
    <Stack gap={1.5}>
      <Stack direction={{ xs: 'column', md: 'row' }} gap={1.5}>
        <TextField fullWidth size="small" id={`${id}-name`} value={rule.name} label={t(RSC.GESTURES_BUILDER_NAME)}
          placeholder={t(RSC.GESTURES_BUILDER_GROUP, { number: String(number) })} InputLabelProps={{ shrink: true }}
          inputProps={{ maxLength: 80 }}
          onChange={(event) => update((current) => ({ ...current, name: event.target.value }))} />
        <TextField fullWidth select size="small" id={`${id}-command`} value={rule.command} label={t(RSC.GESTURES_BUILDER_COMMAND)}
          onChange={(event) => update((current) => ({ ...current, command: event.target.value as GestureCommand }))}>
          {VIEWER_GESTURE_COMMANDS.map((command) => <MenuItem key={command} value={command}>{t(commandLabels[command])}</MenuItem>)}
        </TextField>
        <Button variant={testing.enabled.has(rule.id) ? 'contained' : 'outlined'} size="small"
          aria-pressed={testing.enabled.has(rule.id)} onClick={() => testing.toggle(rule.id)} sx={{ alignSelf: { xs: 'end', md: 'stretch' } }}>
          {t(RSC.GESTURES_TEST_TOGGLE)}
        </Button>
      </Stack>
      <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1.5}>
        <TextField select size="small" id={`${id}-trigger`} value={rule.trigger} sx={{ minWidth: 135 }}
          label={t(RSC.GESTURES_TRIGGER_LABEL)}
          onChange={(event) => update((current) => ({ ...current, trigger: event.target.value as GestureTrigger }))}>
          <MenuItem value="once">{t(RSC.GESTURES_TRIGGER_ONCE)}</MenuItem>
          <MenuItem value="repeat">{t(RSC.GESTURES_TRIGGER_REPEAT)}</MenuItem>
        </TextField>
        {rule.trigger === 'repeat' && <TextField size="small" id={`${id}-interval`} type="number" sx={{ width: 145 }}
          label={t(RSC.GESTURES_INTERVAL_LABEL)} value={rule.intervalMs ?? ''} InputLabelProps={{ shrink: true }}
          inputProps={{ min: 1, step: 1 }} placeholder={String(DEFAULT_GESTURE_INTERVAL_MS)}
          onChange={(event) => {
            const value = event.target.value;
            const intervalMs = positiveInterval(event.target instanceof HTMLInputElement ? event.target.valueAsNumber : NaN);
            if (value === '' || intervalMs !== undefined) update((current) => ({ ...current, intervalMs }));
          }} />}
        <FormControlLabel control={<Checkbox size="small" checked={rule.mix}
          onChange={(_, mix) => update((current) => ({ ...current, mix }))} />} label={t(RSC.GESTURES_MIX_LABEL)} />
      </Stack>
      <Divider />
      {rule.conditions.map((condition, index) => <ConditionFields key={index} id={`${id}-condition-${index}`}
        condition={condition}
        update={(next) => update((current) => ({ ...current, conditions: current.conditions.map((item, position) => position === index ? next : item) }))}
        remove={rule.conditions.length > 1 ? () => update((current) => ({
          ...current, conditions: current.conditions.filter((_, position) => position !== index),
        })) : undefined} />)}
      <Stack direction="row" justifyContent="space-between" flexWrap="wrap" gap={1}>
        <Button size="small" onClick={() => update((current) => ({
          ...current, conditions: [...current.conditions, newCondition('leftFingers')],
        }))}>{t(RSC.GESTURES_BUILDER_ADD_CONDITION)}</Button>
        <Button size="small" color="error" onClick={() => gestureBindings.remove(rule.id)}>{t(RSC.GESTURES_BUILDER_DELETE)}</Button>
      </Stack>
    </Stack>
  </Paper>;
}

function TestResults({ testing }: { testing: GestureTestSession }) {
  const { t } = usePdfitI18n();
  const { status } = testing.camera;
  if (status === 'off') return null;
  const error = status === 'setup' ? ViewerRsc.VIEWER_GESTURE_SETUP_ALERT
    : status === 'recognitionFailed' ? ViewerRsc.VIEWER_GESTURE_FAILED_ALERT
    : status === 'https' || status === 'unsupported' || status === 'denied' || status === 'failed' || status === 'unavailable'
      ? mediaIssueKey[status] : undefined;
  return <Paper variant="outlined" sx={{ p: 1.5, position: 'sticky', bottom: 8, zIndex: 1 }}>
    <Stack gap={0.75}>
      <Typography variant="subtitle2" component="h3">{t(RSC.GESTURES_TEST_HEADING)}</Typography>
      {error ? <DismissibleAlert severity="warning">{t(error)}</DismissibleAlert> : <Box role="status" aria-live="polite">
        {status === 'starting' ? t(ViewerRsc.VIEWER_GESTURE_STARTING_STATUS)
          : testing.recognized.length === 0 ? t(RSC.GESTURES_TEST_WAITING)
          : <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.75}>
            <Typography variant="body2">{t(RSC.GESTURES_TEST_RECOGNIZED)}</Typography>
            {gestureBindings.rules.flatMap((rule, index) => testing.recognized.includes(rule.id)
              ? [<Chip key={rule.id} variant="outlined" size="small"
                sx={{ color: 'text.primary', borderColor: 'success.main' }}
                label={rule.name.trim() || t(RSC.GESTURES_BUILDER_GROUP, { number: String(index + 1) })} />]
              : [])}
          </Stack>}
      </Box>}
    </Stack>
  </Paper>;
}

export function GestureBindingsSettings() {
  const { t } = usePdfitI18n();
  const testing = useMemo(() => new GestureTestSession(), []);
  useSyncExternalStore(gestureBindings.subscribe, gestureBindings.getVersion, gestureBindings.getVersion);
  useSyncExternalStore(testing.subscribe, testing.getVersion, testing.getVersion);
  useEffect(() => {
    let previous = gestureBindings.rules;
    const unsubscribe = gestureBindings.subscribe(() => {
      if (previous === gestureBindings.rules) return;
      previous = gestureBindings.rules;
      testing.updateRules();
    });
    return () => { unsubscribe(); testing.stop(); };
  }, [testing]);
  return <Box component="section" id="hand-gesture-bindings" aria-labelledby="hand-gesture-bindings-heading">
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} sx={{ mb: 2 }}>
      <Typography variant="subtitle1" component="h2" id="hand-gesture-bindings-heading">{t(RSC.SETTINGS_GESTURES_TITLE_TEXT)}</Typography>
      <Button size="small" onClick={() => gestureBindings.reset()}>{t(RSC.SETTINGS_GESTURES_RESET_BUTTON)}</Button>
    </Stack>
    <Stack gap={2}>
      {gestureBindings.rules.length > 0 && <Typography variant="body2" color="text.secondary">
        {t(RSC.GESTURES_BUILDER_AND)}
      </Typography>}
      {gestureBindings.rules.map((rule, index) => <GestureEditor key={rule.id} rule={rule} number={index + 1} testing={testing} />)}
      <Button variant="outlined" sx={{ alignSelf: 'start' }} onClick={() => gestureBindings.add()}>{t(RSC.GESTURES_BUILDER_ADD)}</Button>
      <TestResults testing={testing} />
    </Stack>
    {gestureBindings.saveFailed && <DismissibleAlert severity="warning" sx={{ mt: 2 }}>{t(RSC.SETTINGS_GESTURES_SAVE_ALERT)}</DismissibleAlert>}
  </Box>;
}
