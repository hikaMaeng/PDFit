import { memo, useMemo, useSyncExternalStore } from 'react';
import { CircularProgress, Stack, Typography } from '@mui/material';
import type { LibrarianText } from './messages.js';
import type { Conversation } from './model/Conversation.js';
import { elapsedClock } from './elapsed.js';

function Elapsed({ startedAt, t }: { startedAt: number; t: LibrarianText }) {
  const clock = useMemo(() => elapsedClock(startedAt), [startedAt]);
  const seconds = useSyncExternalStore(clock.subscribe, clock.seconds, clock.seconds);
  return <>{' · '}{t.seconds(seconds)}</>;
}

export const WorkingStatus = memo(function WorkingStatus({ model, running, observer, t }: {
  model: Conversation; running: boolean; observer: boolean; t: LibrarianText;
}) {
  useSyncExternalStore(model.working.subscribe, model.working.getVersion, model.working.getVersion);
  useSyncExternalStore(model.activity.subscribe, model.activity.getVersion, model.activity.getVersion);
  const { value: working } = model.working;
  const { value: activity } = model.activity;
  if (!working && !running) return null;
  return <Stack role="status" direction="row" spacing={1} alignItems="center" sx={{ mt: 2 }}>
    <CircularProgress size={16} />
    <Typography variant="caption">
      {working ?? activity?.label ?? (activity?.phase === 'generating' ? t.generating(activity.prefill)
        : observer ? t.observing : t.checkingServer)}
      {activity && <Elapsed startedAt={activity.localStart} t={t} />}
    </Typography>
  </Stack>;
});
