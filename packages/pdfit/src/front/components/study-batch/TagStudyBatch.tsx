import { PopupDialog } from '../viewer-popup/Popup.js';
import { scheduleVisiblePoll } from '../../model/visiblePoll.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import PlaylistPlayIcon from '@mui/icons-material/PlaylistPlay';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip, CircularProgress,
  DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import {
  STUDY_COMIC_PATH, type StudyBatch, type StudyBatchBook, type StudyBatchResponse,
} from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n, type PdfitI18n } from '../../i18n/usePdfitI18n.js';
import { viewerUrl } from '../../viewer/openViewer.js';
import { comicKeys, comicStageKeys, studyComicErrorKeys } from '../study-comic/resource.js';
import { RSC } from './resource.js';
import { preparationRetryCommand, preparationRetryScheduled, type RetryPreparationCommand } from './preparationStatus.js';
import { hasProductionStage, pausedComicSections, sectionRetryCommand, sectionStatusKey, type RetrySectionCommand } from './sectionStatus.js';

type BookLocation = Pick<StudyBatchBook, 'folder' | 'filename'>;
type BatchCommand = { action: 'start'; tag: string; books: BookLocation[]; language: string; setId: string }
  | { action: 'pause' | 'resume' | 'retry'; id: string }
  | RetrySectionCommand | RetryPreparationCommand;

const batchLabels: Record<StudyBatch['status'], RSC> = {
  running: RSC.LIBRARY_STUDY_BATCH_RUNNING_STATUS,
  paused: RSC.LIBRARY_STUDY_BATCH_PAUSED_STATUS,
  attention: RSC.LIBRARY_STUDY_BATCH_ATTENTION_STATUS,
  done: RSC.LIBRARY_STUDY_BATCH_DONE_STATUS,
};
const bookLabels: Record<StudyBatchBook['stage'], RSC> = {
  ocr: RSC.LIBRARY_STUDY_BATCH_OCR_STATUS,
  outline: RSC.LIBRARY_STUDY_BATCH_OUTLINE_STATUS,
  comic: RSC.LIBRARY_STUDY_BATCH_COMIC_STATUS,
  done: RSC.LIBRARY_STUDY_BATCH_DONE_STATUS,
  failed: RSC.LIBRARY_STUDY_BATCH_FAILED_STATUS,
};

function detailText(detail: string | undefined, waiting: boolean, t: PdfitI18n['t']): string | undefined {
  if (!detail) return undefined;
  const page = /^ocr(?::|-[^:]+:page=)(\d+)$/.exec(detail)?.[1];
  if (page) return waiting ? t(comicKeys.readingSourcePage, { page }) : t(comicKeys.missingOcrPages, { pages: page });
  if (detail.endsWith('-source-unavailable') || detail.endsWith('-invalid-page-count')) return t(RSC.LIBRARY_STUDY_BATCH_SOURCE_ALERT);
  if (detail.startsWith('outline-')) return t(comicKeys.outline);
  if (detail.startsWith('ocr-')) return t(comicKeys.ocr);
  if (detail === 'manualDraft') return t(comicKeys.draftOnly);
  if (detail === 'publication') return t(comicKeys.resultUnavailable);
  if (detail === 'cancelled') return t(comicKeys.queueCancelled);
  if (detail === 'script' && waiting) return t(comicKeys.writing);
  if (detail === 'images' && waiting) return t(comicKeys.drawing);

  const [stage, cause, reason] = detail.split(':');
  const stageKey = stage === 'art' ? comicKeys.queueImages : stage === 'lettering' ? comicKeys.letteringPage
    : Object.prototype.hasOwnProperty.call(comicStageKeys, stage) ? comicStageKeys[stage as keyof typeof comicStageKeys] : undefined;
  const issueKey = reason === 'timeout' ? RSC.LIBRARY_STUDY_BATCH_TIMEOUT_ALERT
    : reason === 'modelLoading' ? RSC.LIBRARY_STUDY_BATCH_MODEL_ALERT
    : reason === 'reviewRejected' ? RSC.LIBRARY_STUDY_BATCH_REVIEW_ALERT
    : reason === 'lessonRejected' ? RSC.LIBRARY_STUDY_BATCH_LESSON_ALERT
    : reason === 'transport' ? comicKeys.comicaiConnection
    : Object.prototype.hasOwnProperty.call(studyComicErrorKeys, cause ?? detail) ? studyComicErrorKeys[(cause ?? detail) as keyof typeof studyComicErrorKeys]
    : undefined;
  if (stageKey && issueKey) return `${t(stageKey)} · ${t(issueKey)}`;
  return stageKey ? t(stageKey) : issueKey ? t(issueKey) : undefined;
}

function PausedComics({ batch }: { batch: StudyBatch }) {
  const { t } = usePdfitI18n();
  const linked = pausedComicSections(batch);
  if (!linked.length) return null;
  return <Alert severity="info" role="status" data-testid="study-batch-paused-jobs"
    sx={{ mx: 2, mt: 1, maxHeight: '28vh', overflowY: 'auto', '& .MuiAlert-message': { minWidth: 0 } }}>
    <Stack spacing={1} sx={{ overflowWrap: 'anywhere' }}>
      {linked.map(({ book, section }) => <Box key={JSON.stringify([book.folder, book.filename, section.key])}>
        <Typography variant="subtitle2" dir="auto" translate="no">{book.filename} · {section.title}</Typography>
        <Typography variant="body2">{t(RSC.LIBRARY_STUDY_BATCH_LAST_CHECK_STATUS, {
          status: detailText(section.detail, true, t) ?? t(RSC.LIBRARY_STUDY_BATCH_WAITING_STATUS),
        })}</Typography>
        {hasProductionStage(section) && <Typography variant="body2">{t(RSC.LIBRARY_STUDY_BATCH_CANCEL_PATH_MESSAGE, {
          contents: t('tableOfContents'), edit: t(comicKeys.manual, { title: section.title }),
          queue: t(comicKeys.queue), cancel: t('cancel'),
        })}</Typography>}
        <Button size="small" href={viewerUrl(book)} target="_blank" rel="noopener">
          {t(RSC.LIBRARY_STUDY_BATCH_OPEN_BOOK_BUTTON)}
        </Button>
      </Box>)}
    </Stack>
  </Alert>;
}

const POLL_INTERVAL_MS = 15_000;
// A browser document stays bound to its account until it reloads.
let batchAvailable: boolean | undefined;

async function studyBatch(signal: AbortSignal, command?: BatchCommand): Promise<StudyBatchResponse | null> {
  // The signed-in Free shell wraps same-origin fetch with its account header and cancellation signal.
  const response = await window.fetch(`${STUDY_COMIC_PATH}/batch`, {
    signal, cache: 'no-store',
    ...(command && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error(), { status: response.status });
  return response.json() as Promise<StudyBatchResponse>;
}

export default function TagStudyBatch({ tag, books, reloadBooks }: {
  tag: string; books: BookLocation[]; reloadBooks: () => Promise<void>;
}) {
  const { t, language } = usePdfitI18n();
  const title = useId();
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(batchAvailable);
  const [data, setData] = useState<StudyBatchResponse>();
  const [readError, setReadError] = useState(false);
  const [actionError, setActionError] = useState<RSC>();
  const [setId, setSetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const revision = useRef(0);
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    if (!open && batchAvailable !== undefined) return;
    const controller = new AbortController();
    let cancelPoll: (() => void) | undefined;
    const load = async () => {
      const current = revision.current;
      let scheduleNext = true;
      try {
        if (mutation.current) return;
        const next = await studyBatch(controller.signal);
        if (controller.signal.aborted || current !== revision.current) return;
        scheduleNext = next !== null;
        batchAvailable = scheduleNext;
        setAvailable(scheduleNext);
        if (open) setData(previous => previous && next && JSON.stringify(previous) === JSON.stringify(next)
          ? previous : next ?? undefined);
        setReadError(false);
      } catch {
        if (controller.signal.aborted || current !== revision.current) return;
        setReadError(true);
      } finally {
        if (scheduleNext && open && !controller.signal.aborted) cancelPoll = scheduleVisiblePoll(load, POLL_INTERVAL_MS);
      }
    };
    void load();
    return () => { controller.abort(); cancelPoll?.(); };
  }, [open, refresh]);

  const submit = async (command: BatchCommand) => {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    revision.current++;
    setBusy(true);
    setActionError(undefined);
    try {
      const next = await studyBatch(controller.signal, command);
      if (controller.signal.aborted) return;
      setData(next ?? undefined);
      setReadError(false);
      if (next === null) {
        batchAvailable = false;
        setAvailable(false);
        setOpen(false);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const conflict = error instanceof Error && 'status' in error && error.status === 409;
      setActionError(conflict ? RSC.LIBRARY_STUDY_BATCH_CONFLICT_ALERT : RSC.LIBRARY_STUDY_BATCH_ACTION_ALERT);
      setReadError(true);
      setRefresh(value => value + 1);
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  if (available === false || (!open && available === undefined && !readError)) return null;
  const batch = data?.batch?.tag === tag ? data.batch : null;
  const other = data?.batch && data.batch.tag !== tag && data.batch.status !== 'done' ? data.batch : null;
  const canStart = data && (!data.batch || data.batch.status === 'done' || data.batch.status === 'attention');
  const sets = data?.sets.filter((set) => set.episodeCount > 0) ?? [];
  const selected = sets.some((set) => set.id === setId) ? setId : '';
  const openQueue = () => {
    setData(undefined);
    setReadError(false);
    setActionError(undefined);
    setOpen(true);
  };

  return <>
    <Button data-testid="tag-study-batch-open" size="small" startIcon={<PlaylistPlayIcon />} onClick={openQueue}>
      {t(RSC.LIBRARY_STUDY_BATCH_OPEN_BUTTON)}
    </Button>
    {open && <PopupDialog open onClose={() => setOpen(false)} aria-labelledby={title} maxWidth="sm" fullWidth scroll="paper">
      <DialogTitle id={title}>{t(RSC.LIBRARY_STUDY_BATCH_TITLE_TEXT)}</DialogTitle>
      <DialogContent dividers data-testid="tag-study-batch-panel">
        <Stack spacing={2}>
          {!data && !readError && <CircularProgress size={22} aria-label={t('loading')} />}
          {readError && <DismissibleAlert key={refresh} severity="warning" action={<Button onClick={() => setRefresh(value => value + 1)}>{t('retry')}</Button>}>
            {t(RSC.LIBRARY_STUDY_BATCH_READ_ALERT)}
          </DismissibleAlert>}
          {actionError && <DismissibleAlert key={actionError} severity="warning" action={actionError === RSC.LIBRARY_STUDY_BATCH_CONFLICT_ALERT ?
            <Button onClick={() => { void reloadBooks(); setRefresh(value => value + 1); }}>{t('refresh')}</Button> : undefined}>
            {t(actionError)}
          </DismissibleAlert>}
          {other && <Alert severity="info" action={<Button component={Link} to={`/tag/${encodeURIComponent(other.tag)}`}>
            {t(RSC.LIBRARY_STUDY_BATCH_OPEN_TAG_BUTTON)}
          </Button>}>{t(RSC.LIBRARY_STUDY_BATCH_OTHER_TAG_MESSAGE, { tag: other.tag })}</Alert>}
          {batch && <>
            <Stack direction="row" spacing={1} useFlexGap alignItems="center" flexWrap="wrap" role="status">
              <Chip label={t(batchLabels[batch.status])} size="small" color={batch.status === 'attention' ? 'warning' : 'default'} />
              <Typography variant="body2">{t(RSC.LIBRARY_STUDY_BATCH_BOOK_PROGRESS_STATUS, {
                done: batch.books.filter(book => book.stage === 'done').length, total: batch.books.length,
              })}</Typography>
            </Stack>
            {batch.pauseReason === 'storage' && <DismissibleAlert severity="warning">{t(RSC.LIBRARY_STUDY_BATCH_DISK_ALERT)}</DismissibleAlert>}
            {batch.status === 'paused' && <Typography variant="body2" color="text.secondary">
              {t(RSC.LIBRARY_STUDY_BATCH_PAUSE_MESSAGE)}
            </Typography>}
            <Box>
              {batch.books.map((book, bookIndex) => <BatchBook key={JSON.stringify([book.folder, book.filename])}
                book={book} bookIndex={bookIndex} batch={batch} retryDisabled={busy || readError} onRetry={submit} />)}
            </Box>
          </>}
          {canStart && <Stack spacing={1.5}>
            <Typography variant="body2">{t(RSC.LIBRARY_STUDY_BATCH_BOOKS_MESSAGE, { count: books.length })}</Typography>
            {sets.length ? <TextField select size="small" label={t(comicKeys.set)} value={selected}
              onChange={event => setSetId(event.target.value)} disabled={busy || readError} data-testid="tag-study-batch-set">
              {sets.map(set => <MenuItem key={set.id} value={set.id}>{set.name}</MenuItem>)}
            </TextField> : <Alert severity="info">{t(comicKeys.noPreparedEpisodes)}</Alert>}
          </Stack>}
        </Stack>
      </DialogContent>
      {batch?.status === 'paused' && <PausedComics batch={batch} />}
      <DialogActions>
        {busy && <CircularProgress size={18} aria-label={t('loading')} />}
        <Button onClick={() => setOpen(false)}>{t('close')}</Button>
        {batch?.status === 'running' && <Button disabled={busy || readError} onClick={() => void submit({ action: 'pause', id: batch.id })}>
          {t(RSC.LIBRARY_STUDY_BATCH_PAUSE_BUTTON)}
        </Button>}
        {batch?.status === 'paused' && <Button variant="contained" disabled={busy || readError} onClick={() => void submit({ action: 'resume', id: batch.id })}>
          {t(RSC.LIBRARY_STUDY_BATCH_RESUME_BUTTON)}
        </Button>}
        {batch?.status === 'attention' && <Button variant="contained" disabled={busy || readError} onClick={() => void submit({ action: 'retry', id: batch.id })}>
          {t(RSC.LIBRARY_STUDY_BATCH_RETRY_BUTTON)}
        </Button>}
        {canStart && <Button variant="contained" data-testid="tag-study-batch-start"
          disabled={busy || readError || !selected || !books.length}
          onClick={() => void submit({ action: 'start', tag, books, language, setId: selected })}>
          {t(RSC.LIBRARY_STUDY_BATCH_START_BUTTON)}
        </Button>}
      </DialogActions>
    </PopupDialog>}
  </>;
}

function BatchBook({ book, bookIndex, batch, retryDisabled, onRetry }: {
  book: StudyBatchBook; bookIndex: number; batch: Pick<StudyBatch, 'id' | 'status'>;
  retryDisabled: boolean; onRetry: (command: RetrySectionCommand | RetryPreparationCommand) => Promise<void>;
}) {
  const { t } = usePdfitI18n();
  const [expanded, setExpanded] = useState(book.stage === 'failed');
  const preparationHint = useId();
  const sourceHint = useId();
  const retryPreparation = preparationRetryCommand(batch, bookIndex, book);
  const preparationScheduled = preparationRetryScheduled(book);
  const failures = book.sections?.filter(section => section.state === 'failed') ?? [];
  const detail = preparationScheduled ? undefined : detailText(book.detail || failures[0]?.detail, false, t);
  const showOcr = book.stage === 'ocr' || book.failedStage === 'ocr';
  const done = book.sections ? book.sections.filter(section => section.state === 'done').length : showOcr ? book.done : undefined;
  const total = book.sections?.length ?? (showOcr ? book.total : undefined);
  return <Accordion disableGutters variant="outlined" expanded={expanded} onChange={(_, next) => setExpanded(next)}>
    <AccordionSummary expandIcon={<ExpandMoreIcon />}>
      <Stack sx={{ minWidth: 0 }} spacing={0.5}>
        <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }} translate="no">{book.filename}</Typography>
        <Stack direction="row" spacing={1} useFlexGap alignItems="center" flexWrap="wrap">
          <Chip size="small" color={book.stage === 'failed' ? 'warning' : 'default'} label={t(bookLabels[book.stage])} />
          {book.failedStage && <Chip size="small" variant="outlined" label={t(bookLabels[book.failedStage])} />}
          {preparationScheduled && <Chip size="small" variant="outlined" label={t(RSC.LIBRARY_STUDY_BATCH_RETRY_SCHEDULED_STATUS)} />}
          {done !== undefined && total !== undefined && <Typography color="text.secondary" variant="body2">
            {t(RSC.LIBRARY_STUDY_BATCH_PROGRESS_STATUS, { done, total })}
          </Typography>}
          {failures.length > 0 && <Chip size="small" color="warning" variant="outlined"
            label={t(RSC.LIBRARY_STUDY_BATCH_FAILED_SECTIONS_STATUS, { count: failures.length })} />}
        </Stack>
        {detail && book.stage !== 'failed' && <Typography color="text.secondary" variant="body2" dir="auto"
          sx={{ overflowWrap: 'anywhere' }}>{detail}</Typography>}
      </Stack>
    </AccordionSummary>
    {detail && book.stage === 'failed' && <DismissibleAlert severity="error">{detail}</DismissibleAlert>}
    {expanded && <AccordionDetails>
      <Button size="small" href={viewerUrl(book)} target="_blank" rel="noopener">{t(RSC.LIBRARY_STUDY_BATCH_OPEN_BOOK_BUTTON)}</Button>
      {retryPreparation && <>
        <Button size="small" disabled={retryDisabled} aria-describedby={preparationHint}
          onClick={() => void onRetry(retryPreparation)}>
          {t(RSC.LIBRARY_STUDY_BATCH_RETRY_PREPARATION_BUTTON)}
        </Button>
        <Typography id={preparationHint} variant="body2" color="text.secondary">
          {t(RSC.LIBRARY_STUDY_BATCH_RETRY_PREPARATION_MESSAGE)}
        </Typography>
      </>}
      {!!book.sections?.length && <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, my: 1 }}>
        {book.sections.map((section, sectionIndex) => {
          const status = sectionStatusKey(batch.status, section);
          const retry = sectionRetryCommand(batch, bookIndex, section);
          const retrySource = sectionRetryCommand(batch, bookIndex, section, 'refreshSource');
          const sourceHintId = `${sourceHint}-${sectionIndex}`;
          return <Box component="li" key={section.key} sx={{ borderTop: '1px solid', borderColor: 'divider', pt: 1 }}>
            <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{section.title}</Typography>
              <Chip size="small" variant="outlined" label={t(status)} color={section.state === 'failed' ? 'warning' : 'default'} />
            </Stack>
            {section.detail && section.state === 'failed' ? <DismissibleAlert severity="error">
              {detailText(section.detail, false, t)}
            </DismissibleAlert> : section.detail && <Typography variant="body2" color="text.secondary" dir="auto"
              sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>{detailText(section.detail, section.state === 'waiting', t)}</Typography>}
            {retry && <Button size="small" disabled={retryDisabled} onClick={() => void onRetry(retry)}>
              {t(RSC.LIBRARY_STUDY_BATCH_RETRY_SECTION_BUTTON)}
            </Button>}
            {retrySource && <>
              <Button size="small" disabled={retryDisabled} aria-describedby={sourceHintId} onClick={() => void onRetry(retrySource)}>
                {t(RSC.LIBRARY_STUDY_BATCH_RETRY_CORRECTED_SOURCE_BUTTON)}
              </Button>
              <Typography id={sourceHintId} variant="body2" color="text.secondary">
                {t(RSC.LIBRARY_STUDY_BATCH_RETRY_CORRECTED_SOURCE_MESSAGE)}
              </Typography>
            </>}
          </Box>;
        })}
      </Stack>}
    </AccordionDetails>}
  </Accordion>;
}
