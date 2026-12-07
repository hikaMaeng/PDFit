import { useSyncExternalStore } from 'react';
import { Box, IconButton, Link, Tooltip } from '@mui/material';
import PanToolIcon from '@mui/icons-material/PanTool';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { mediaIssueKey, RSC as MediaRsc } from '../../components/media-inputs/resource.js';
import { RSC } from './resource.js';
import type { HandGestureSession } from './session.js';
import type { GestureCommand } from '../../model/media-inputs/gestureBindings.js';

const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', p: 0, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' };

export function HandGestureButton({ session, runCommand, floating = false }: {
  session: HandGestureSession;
  runCommand: (command: Exclude<GestureCommand, 'none'>) => void;
  floating?: boolean;
}) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(session.subscribe, session.getVersion, session.getVersion);
  const { active, status } = session;
  const label = t(RSC.VIEWER_GESTURE_TOGGLE_BUTTON);
  const hint = t(RSC.VIEWER_GESTURE_POSES_MESSAGE);
  const statusText = status === 'off' ? '' : t(status === 'starting' ? RSC.VIEWER_GESTURE_STARTING_STATUS
    : status === 'GPU' ? RSC.VIEWER_GESTURE_GPU_STATUS
    : status === 'CPU' ? RSC.VIEWER_GESTURE_CPU_STATUS
    : status === 'setup' ? RSC.VIEWER_GESTURE_SETUP_ALERT
    : status === 'noRules' ? MediaRsc.GESTURES_NO_RULES
    : status === 'recognitionFailed' ? RSC.VIEWER_GESTURE_FAILED_ALERT : mediaIssueKey[status]);
  if (floating && status === 'off') return null;
  return <Box sx={floating ? { position: 'absolute', insetBlockStart: 8, insetInlineEnd: 8, zIndex: 6, bgcolor: 'background.paper', borderRadius: 2 } : { display: 'inline-flex' }}>
    <Tooltip title={statusText ? `${statusText} ${hint}` : hint} describeChild arrow>
      <IconButton size="small" aria-label={label} aria-pressed={active} color={active ? 'primary' : 'default'}
        onClick={() => void session.toggle(runCommand)}>
        <PanToolIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Box component="span" role="status" sx={visuallyHidden}>{statusText}</Box>
    {statusText && !active && <Box sx={{ alignSelf: 'center', color: 'error.main', typography: 'caption', maxWidth: 200 }}>
      {status === 'setup' || status === 'noRules' ? <Link href="/settings?tab=media" target="_blank" rel="noopener">{statusText}</Link> : statusText}
    </Box>}
  </Box>;
}
