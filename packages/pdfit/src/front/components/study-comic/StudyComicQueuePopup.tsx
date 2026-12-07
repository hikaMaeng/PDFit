import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Box, Button, LinearProgress, Stack, Typography } from '@mui/material';
import type { ComicJob } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { activeComicJob, studyComicQueue as queue } from './queue.js';
import { comicKeys as k, studyComicErrorKeys } from './resource.js';
import { StudyComicPopup } from './StudyComicPopup.js';

function stageLabels(job: ComicJob) {
  const live = job.running ? k.queueRunning : k.queueWaiting;
  const terminal = job.phase === 'cancelled' ? k.queueCancelled : k.queueFailed;
  const script = job.scriptSkipped ? k.queueSkipped
    : job.phase === 'script' ? live
    : job.total > 0 || job.phase === 'done' ? k.queueDone : terminal;
  const images = job.phase === 'images' ? live : job.phase === 'done' ? k.queueDone
    : job.total > 0 || job.phase === 'cancelled' ? terminal : k.queueWaiting;
  return { script, images };
}

export function StudyComicQueuePopup() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(queue.subscribe, queue.getVersion, queue.getVersion);
  useEffect(() => { if (queue.open) return queue.watch(); }, [queue.open]);
  if (!queue.open) return null;

  return <StudyComicPopup kind="study-comic-queue" bookKey="all" title={t(k.queue)} onClose={queue.close}>
    <Stack component="ul" spacing={0} sx={{ listStyle: 'none', p: 0, pb: 3, m: 0, flex: 1, minHeight: 0, overflowY: 'auto' }}>
      {Array.from(queue.jobs.values(), (job) => {
        const { script, images } = stageLabels(job);
        const { title } = job.section;
        return <Stack key={job.id} component="li" data-comic-job-state={job.phase} spacing={0.75}
          sx={{ px: 1.5, py: 1.25, borderBottom: 1, borderColor: 'divider' }}>
          <Stack direction="row" alignItems="start" gap={1}>
            <Box sx={{ flex: 1, overflowWrap: 'anywhere' }}>
              <Typography component="h3" variant="subtitle2">{title}</Typography>
              <Typography variant="caption" color="text.secondary">{job.bookTitle}</Typography>
            </Box>
            {activeComicJob(job) && <Button size="small" color="error" onClick={() => void queue.cancel(job.id)}
              aria-label={t(k.queueCancel, { title })} disabled={queue.cancelling.has(job.id)}>{t('cancel')}</Button>}
          </Stack>
          <Box role="status" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, color: 'text.secondary' }}>
            <Typography variant="caption">{t(k.queueScript)} · {t(script)}</Typography>
            <Typography variant="caption">{t(k.queueImages)} · {t(images)}{job.total > 0
              ? ` · ${t(k.queueImageCount, { done: job.done, total: job.total })}` : ''}</Typography>
          </Box>
          {job.phase === 'images' && job.total > 0 && <LinearProgress aria-label={t(k.queueImages)}
            variant="determinate" value={job.done / job.total * 100} />}
          {job.error && <Alert severity="error">{t(studyComicErrorKeys[job.error])}</Alert>}
          {queue.cancelErrors.has(job.id) && <Alert severity="error">{t(k.queueCancelError)}</Alert>}
        </Stack>;
      })}
    </Stack>
  </StudyComicPopup>;
}
