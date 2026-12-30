import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import { Box, Button, ButtonBase, Stack, Typography } from '@mui/material';
import type { ComicTask } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { studyComicQueue as queue } from './queue.js';
import { comicKeys as k, comicStageKeys, comicTaskStatusKeys, studyComicErrorKeys } from './resource.js';
import { StudyComicPopup } from './StudyComicPopup.js';

import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { ComicTaskPreview } from './ComicTaskPreview.js';
import { ProductionDetails } from './ProductionReader.js';

type Selection = { task: ComicTask; stage: string };
const QueueRow = memo(function QueueRow({ task, preview, error, pending }: {
  task: ComicTask;
  preview: (selection: Selection) => void;
  error?: 'cancel' | 'retry';
  pending: boolean;
}) {
  const { t } = usePdfitI18n();
  const { title, first, last } = task.section;
  const stage = task.stage === 'image' ? t(task.kind === 'production' ? k.panelImage : k.imagePage, { page: task.page })
    : task.stage === 'lettering' ? t(k.letteringPage, { page: task.page }) : t(comicStageKeys[task.stage]);
  const label = `${title} · ${stage}`;
  const running = task.status === 'queued' || task.status === 'running';
  return <Stack component="li" data-comic-task-stage={task.stage} data-comic-task-state={task.status}
    spacing={0.5} sx={{ position: 'relative', px: 1.5, py: 1, borderBottom: 1, borderColor: 'divider' }}>
    <Stack direction="row" alignItems="center" gap={1}>
      <Box sx={{ flex: 1, paddingInlineEnd: task.status === 'done' ? 3 : 0, overflowWrap: 'anywhere' }}>
        <Typography component="h3" variant="subtitle2">{title}</Typography>
        <Typography variant="caption" color="text.secondary">{task.bookTitle} · {t(k.range, { first, last })}</Typography>
        <ProductionDetails details={task.production} />
      </Box>
      {task.status === 'done' && <ButtonBase aria-haspopup="dialog" aria-label={t(k.previewTask, { stage: label })}
        onClick={() => preview({ task, stage })} sx={{ position: 'absolute', inset: 0, width: '100%',
          justifyContent: 'flex-end', px: 1, color: 'text.secondary', '&:hover': { bgcolor: 'action.hover' },
          '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 } }}>
        <ChevronRightIcon fontSize="small" />
      </ButtonBase>}
      {running && <Button size="small" color="error" onClick={() => void queue.change(task, 'cancel')}
        aria-label={t(k.queueCancel, { title: label })} disabled={pending}>{t('cancel')}</Button>}
      {task.canRetry && <Button size="small" onClick={() => void queue.change(task, 'retry')}
        aria-label={t(k.reworkStage, { stage: label })} disabled={pending}>{t(k.retry)}</Button>}
    </Stack>
    <Typography component="div" role="status" variant="caption" color="text.secondary">
      {stage} · {t(comicTaskStatusKeys[task.status])}
    </Typography>
    {task.reviewPanel && task.artObservation ? <DismissibleAlert key={task.artObservation} severity="error" dir="auto">
      {t(k.panel, { number: task.reviewPanel })} · {task.artObservation}
    </DismissibleAlert> : task.error && <DismissibleAlert severity="error">{t(studyComicErrorKeys[task.error])}</DismissibleAlert>}
    {error && <DismissibleAlert severity="error">{t(error === 'cancel' ? k.queueCancelError : k.failed)}</DismissibleAlert>}
  </Stack>;
});

export const StudyComicQueuePopup = memo(function StudyComicQueuePopup() {
  const { t } = usePdfitI18n();
  const [selected, select] = useState<Selection | null>(null);
  const snapshot = () => queue.open ? queue.getVersion() : null;
  useSyncExternalStore(queue.subscribe, snapshot, snapshot);
  useEffect(() => { if (queue.open) return queue.watch(); }, [queue.open]);
  if (!queue.open) return null;
  const tasks = [...queue.tasks.values()];

  return <><StudyComicPopup kind="study-comic-queue" bookKey="all" title={t(k.queue)} onClose={() => { select(null); queue.close(); }}>
    <Box data-popup-body="" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', pb: 3 }}>
      {!tasks.length && <Typography role="status" variant="body2" sx={{ p: 1.5 }}>{t(k.loading)}</Typography>}
      {[false, true].map((images) => {
        const title = t(images ? k.queueImages : k.queueScript);
        return <Box key={String(images)} component="section" aria-label={title}>
          <Typography component="h2" variant="subtitle2" sx={{ px: 1.5, py: 1, bgcolor: 'action.hover' }}>{title}</Typography>
          <Stack component="ul" aria-label={title} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {tasks.filter((task) => (task.stage === 'image') === images).map((task) => <QueueRow key={task.id} task={task} preview={select}
              error={queue.errors.get(task.id)} pending={queue.pending.has(task.id)} />)}
          </Stack>
        </Box>;
      })}
    </Box>
  </StudyComicPopup>
    {selected && <ComicTaskPreview key={selected.task.id} {...selected} onClose={() => select(null)} />}
  </>;
});
