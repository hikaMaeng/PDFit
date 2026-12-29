import { DismissibleAlert } from '../DismissibleAlert.js';
import { useSyncExternalStore } from 'react';
import { Box, Button, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import type {
  EpisodeGeneration, EpisodeGenerationIssue, EpisodeGenerationProgress,
} from '../../../common/protocol/study-comic/education.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { comicKeys as comic } from '../study-comic/resource.js';
import { studyEducationModel as model } from './model.js';
import { educationKeys as k } from './resource.js';

const statusKeys = {
  queued: comic.queueWaiting, running: comic.queueRunning, succeeded: comic.queueDone,
  failed: k.generationFailed, cancelled: comic.queueCancelled,
} satisfies Record<EpisodeGeneration['status'], string>;

const phases = {
  preparing: k.generationPreparing, assigning: k.generationAssigning, generating: k.generationDrafting,
  validating: k.generationValidating, saving: k.generationSaving,
} satisfies Record<EpisodeGenerationProgress['phase'], string>;

const issues = {
  provider: k.generationProviderError, invalidDraft: k.generationInvalidDraft, invalidInput: k.generationInvalidInput,
  comicAiStorage: k.generationComicAiStorage, missingJob: k.generationMissingJob,
  invalidResults: k.generationInvalidResults, saveFailed: k.generationSaveFailed,
} satisfies Record<EpisodeGenerationIssue, string>;

export function EpisodeGenerationStatus() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.generationProgress.subscribe, model.generationProgress.getVersion, model.generationProgress.getVersion);
  const { busy, generation, generating, generationAction } = model;
  const submitting = generationAction === 'start' || generationAction === 'retry';
  if (!generation && !submitting) return null;

  const current = submitting ? undefined : generation;
  const { status, progress, issue, requested, count } = current ?? {};
  const stopped = status === 'cancelled' || status === 'failed';
  const saved = status === 'succeeded';
  const phase = progress && t(phases[progress.phase]);
  const pending = submitting || generating;
  const completed = progress?.completed;
  const progressValue = requested && completed !== undefined ? 100 * completed / requested : undefined;
  const heading = submitting ? t(k.generationSubmitting) : generationAction === 'cancel' ?
    t(k.generationCancelling) : status && t(statusKeys[status]);

  return <Paper variant="outlined" sx={{ p: 1.5 }}>
    <Stack spacing={1}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={0.5}>
        <Stack role="status" spacing={0.25}>
          <Typography variant="subtitle2" color={status === 'failed' ? 'error.main' : undefined}>{heading}</Typography>
          {!saved && (phase || stopped) && <Typography variant="body2">
            {stopped ? (phase ? t(k.generationStoppedAt, { phase }) : t(k.generationUnknownPhase)) : phase}
          </Typography>}
          {requested !== undefined && <Typography variant="body2" color="text.secondary">
            {saved && count !== undefined ? t(k.generationSaved, { count }) : completed === undefined ?
              t(k.generationRequested, { count: requested }) : t(k.generationVerified, { completed, requested })}
          </Typography>}
        </Stack>
        {generating && !submitting && progress?.phase !== 'saving' &&
          <Button size="small" disabled={busy} onClick={() => model.changeGeneration('cancel')}>{t('cancel')}</Button>}
        {stopped && issue?.code !== 'missingJob' &&
          <Button size="small" disabled={busy} onClick={() => model.changeGeneration('retry')}>{t(k.retry)}</Button>}
      </Stack>
      {pending && <LinearProgress aria-label={t(k.generationProgressLabel)}
        variant={progressValue === undefined ? 'indeterminate' : 'determinate'} value={progressValue}
        aria-valuetext={requested !== undefined && completed !== undefined ?
          t(k.generationVerified, { completed, requested }) : undefined} />}
      {!saved && !!progress?.active?.length && <Box component="ul" sx={{
        m: 0, p: 0, listStyle: 'none', display: 'flex', flexWrap: 'wrap', gap: 0.75,
      }}>
        {progress.active.map(({ index, status: draftStatus }) =>
          <Typography component="li" variant="caption" key={index} sx={{
            px: 1, py: 0.25, border: 1, borderColor: 'divider', borderRadius: 1,
          }}>{t(k.generationEpisode, { index, phase: t(phases[draftStatus]) })}</Typography>)}
      </Box>}
      {issue && <DismissibleAlert severity={stopped ? 'error' : 'info'}>
        {issue.index === undefined ? t(issues[issue.code]) :
          t(k.generationEpisode, { index: issue.index, phase: t(issues[issue.code]) })}
      </DismissibleAlert>}
    </Stack>
  </Paper>;
}
