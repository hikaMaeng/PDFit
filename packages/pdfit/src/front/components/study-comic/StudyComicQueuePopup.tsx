import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import type { ComicTask } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { studyComicQueue as queue } from './queue.js';
import { comicKeys as k, comicStageKeys, comicTaskStatusKeys, studyComicErrorKeys } from './resource.js';
import { StudyComicPopup } from './StudyComicPopup.js';

function QueueRow({ task }: { task: ComicTask }) {
  const { t } = usePdfitI18n();
  const { title, first, last } = task.section;
  const stage = task.stage === 'image' ? t(k.imagePage, { page: task.page })
    : task.stage === 'lettering' ? t(k.letteringPage, { page: task.page }) : t(comicStageKeys[task.stage]);
  const label = `${title} · ${stage}`;
  const error = queue.errors.get(task.id);
  const running = task.status === 'queued' || task.status === 'running';
  return <Stack component="li" data-comic-task-stage={task.stage} data-comic-task-state={task.status}
    spacing={0.5} sx={{ px: 1.5, py: 1, borderBottom: 1, borderColor: 'divider' }}>
    <Stack direction="row" alignItems="center" gap={1}>
      <Box sx={{ flex: 1, overflowWrap: 'anywhere' }}>
        <Typography component="h3" variant="subtitle2">{title}</Typography>
        <Typography variant="caption" color="text.secondary">{task.bookTitle} · {t(k.range, { first, last })}</Typography>
      </Box>
      {running && <Button size="small" color="error" onClick={() => void queue.change(task, 'cancel')}
        aria-label={t(k.queueCancel, { title: label })} disabled={queue.pending.has(task.id)}>{t('cancel')}</Button>}
      {task.canRetry && <Button size="small" onClick={() => void queue.change(task, 'retry')}
        aria-label={t(k.reworkStage, { stage: label })} disabled={queue.pending.has(task.id)}>{t(k.retry)}</Button>}
    </Stack>
    <Typography component="div" role="status" variant="caption" color="text.secondary">
      {stage} · {t(comicTaskStatusKeys[task.status])}
    </Typography>
    {task.error && <Alert severity="error">{t(studyComicErrorKeys[task.error])}</Alert>}
    {error && <Alert severity="error">{t(error === 'cancel' ? k.queueCancelError : k.failed)}</Alert>}
  </Stack>;
}

export function StudyComicQueuePopup() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(queue.subscribe, queue.getVersion, queue.getVersion);
  useEffect(() => { if (queue.open) return queue.watch(); }, [queue.open]);
  if (!queue.open) return null;
  const tasks = [...queue.tasks.values()];

  return <StudyComicPopup kind="study-comic-queue" bookKey="all" title={t(k.queue)} onClose={queue.close}>
    <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', pb: 3 }}>
      {[false, true].map((images) => {
        const title = t(images ? k.queueImages : k.queueScript);
        return <Box key={String(images)} component="section" aria-label={title}>
          <Typography component="h2" variant="subtitle2" sx={{ px: 1.5, py: 1, bgcolor: 'action.hover' }}>{title}</Typography>
          <Stack component="ul" aria-label={title} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {tasks.filter((task) => (task.stage === 'image') === images).map((task) => <QueueRow key={task.id} task={task} />)}
          </Stack>
        </Box>;
      })}
    </Box>
  </StudyComicPopup>;
}
