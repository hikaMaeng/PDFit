import { PopupEditorActions } from './viewer-popup/Popup.js';
import { PdfitMarkdown } from './markdown/PdfitMarkdown.js';
import { DismissibleAlert } from './DismissibleAlert.js';
import React, { memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Box, Button, CircularProgress, IconButton, TextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageSummaryModel } from '../model/pageSummary.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { pageSpeechScriptModel as script } from '../model/pageSpeechScript.js';
import { pageSpeechModel } from '../model/pageSpeech.js';
import { pageSpeechErrors } from './PageSpeechControls.js';
import { RSC } from './resource.js';

const statusStyle = {
  pending: { label: RSC.VIEWER_OCR_SPEECH_LINE_PENDING_STATUS, box: 'action.disabled', text: 'text.secondary' },
  requested: { label: RSC.VIEWER_OCR_SPEECH_LINE_REQUESTED_STATUS, box: 'warning.light', text: 'warning.dark' },
  received: { label: RSC.VIEWER_OCR_SPEECH_LINE_RECEIVED_STATUS, box: 'success.main', text: 'success.main' },
} as const;

export const PageSpeechScriptPanel = memo(function PageSpeechScriptPanel() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(script.subscribe, script.getPanelVersion, script.getPanelVersion);
  const { value, pending, confirming, draft, error } = script;
  const revision = value?.scriptRevision;
  const lines = value?.sentences;
  if (!lines && !error) return null;
  const editLabel = t(RSC.VIEWER_OCR_SPEECH_SCRIPT_EDIT_BUTTON);
  const deleteLabel = t(RSC.VIEWER_OCR_SPEECH_SCRIPT_DELETE_BUTTON);
  const locked = !!pending || !!draft || confirming;
  return <Box component="section" aria-labelledby="page-speech-script-title" data-testid="page-speech-script"
    data-source={lines ? script.cached ? 'cache' : 'prepared' : undefined}
    sx={{ mt: 2, pt: 1, borderTop: 1, borderColor: 'divider', fontSize: '0.875rem' }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: .5 }}>
      <Typography component="h3" id="page-speech-script-title" variant="subtitle2" sx={{ flex: 1 }}>
        {t(RSC.VIEWER_OCR_SPEECH_SCRIPT)}
      </Typography>
      <IconButton size="small" aria-label={editLabel} title={editLabel} disabled={!lines || locked} onClick={() => {
        pageOcrModel.resetSpeech();
        script.beginEdit();
      }}><EditOutlinedIcon fontSize="small" /></IconButton>
      <IconButton size="small" aria-label={deleteLabel} title={deleteLabel} disabled={!lines || locked} onClick={() => {
        pageOcrModel.resetSpeech();
        script.confirmDelete();
      }}><DeleteOutlineIcon fontSize="small" /></IconButton>
    </Box>
    {error && <DismissibleAlert severity="warning" sx={{ my: .5 }}>{t(error === 'speech_failed' || error === 'invalid'
      ? RSC.VIEWER_OCR_SPEECH_SCRIPT_FAILED_ALERT : pageSpeechErrors[error])}</DismissibleAlert>}
    {draft ? <SpeechScriptEditor /> : <>
      {confirming && <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: .5 }}>
        <Typography variant="body2" sx={{ flex: 1 }}>{t(RSC.VIEWER_OCR_SPEECH_SCRIPT_DELETE_MESSAGE)}</Typography>
        <Button size="small" disabled={!!pending} onClick={script.cancel}>{t('cancel')}</Button>
        <Button size="small" color="error" disabled={!!pending} onClick={() => void script.remove()}>{t('delete')}</Button>
      </Box>}
      {lines?.length ? <Box component="ol" sx={{ mt: 0, mb: 0, paddingInlineStart: 3 }}>
        {lines.map((sentence, index) => <SpeechLine key={value?.lineIds?.[index] ?? index}
          id={value?.lineIds?.[index]} revision={revision} index={index} sentence={sentence} locked={locked} />)}
      </Box> : lines ? <Typography variant="body2">{t(RSC.VIEWER_OCR_SPEECH_EMPTY_MESSAGE)}</Typography> : null}
    </>}
  </Box>;
});

type LineProps = { summary?: boolean; id?: string; revision?: string | null; index: number };

// Select primitive snapshots so moving playback updates only the affected rows.
function useSpeechLine({ id, revision, index, summary }: LineProps) {
  const model = summary ? pageSummaryModel : script;
  const readCache = () => model.audioReady(id);
  const cached = useSyncExternalStore(model.subscribe, readCache, readCache);
  const readRequested = () => !cached && pageSpeechModel.getLine(revision, index).synthesis === 'requested';
  const readPlayback = () => pageSpeechModel.getLine(revision, index).playback;
  const requested = useSyncExternalStore(pageSpeechModel.subscribeLines, readRequested, readRequested);
  const playback = useSyncExternalStore(pageSpeechModel.subscribeLines, readPlayback, readPlayback);
  const status: keyof typeof statusStyle = cached ? 'received' : requested ? 'requested' : 'pending';
  return { status, playback, cached };
}

type Navigation = { onPage: (page: number) => void };

function PrepareScriptButton() {
  const { t } = usePdfitI18n();
  const awaitingScript = useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getAwaitingScript, pageSpeechModel.getAwaitingScript);
  const pending = useSyncExternalStore(script.subscribe, () => script.pending, () => script.pending);
  const label = t(RSC.VIEWER_OCR_SPEECH_SCRIPT_GENERATE_BUTTON);
  const busy = !awaitingScript && (pending === 'loading' || pending === 'generating');
  return <Button size="small" aria-label={label} disabled={awaitingScript || !!pending}
    onClick={pageOcrModel.generateSpeechScript} sx={{ textTransform: 'none', overflowWrap: 'anywhere' }}>
    {busy ? <Box component="span" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <CircularProgress size={14} aria-hidden="true" />
      {t(pending === 'generating' ? RSC.VIEWER_OCR_SPEECH_SCRIPT_GENERATING_STATUS : RSC.VIEWER_OCR_SPEECH_SCRIPT_LOADING_STATUS)}
    </Box> : label}
  </Button>;
}

export const PageSpeechProgressBoxes = memo(function PageSpeechProgressBoxes({ onPage, summary }: Navigation & { summary?: boolean }) {
  const model = summary ? pageSummaryModel : script;
  useSyncExternalStore(model.subscribe, model.getPanelVersion, model.getPanelVersion);
  const { sentences, lineIds, scriptRevision } = model.value ?? {};
  if (!sentences) return summary ? null : <PrepareScriptButton />;
  if (!sentences.length) return null;
  return <Box sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0,
    columnGap: `min(2px, calc(20% / ${sentences.length}))` }}>
    {sentences.map((_, index) => <SpeechProgress key={lineIds?.[index] ?? index}
      id={lineIds?.[index]} revision={scriptRevision} index={index} onPage={onPage} summary={summary} locked={model.locked} />)}
  </Box>;
});

const SpeechProgress = memo(function SpeechProgress(props: LineProps & Navigation & { locked: boolean }) {
  const { t } = usePdfitI18n();
  const { status, playback } = useSpeechLine(props);
  const { id, index, onPage, locked } = props;
  const label = t(RSC.VIEWER_OCR_SPEECH_LINE_PLAY_BUTTON, { line: index + 1 });
  return <Box component="button" type="button" disabled={!id || locked} aria-label={label}
    title={`${label} · ${t(statusStyle[status].label)}`}
    onClick={() => pageOcrModel.readAloud(onPage, id)}
    data-testid="page-speech-progress-box" data-tts-state={status} data-playback-state={playback}
    sx={{ flex: '1 1 9px', minWidth: 0, maxWidth: 9, height: 28, p: 0, border: 0, bgcolor: 'transparent',
      '&:enabled': { cursor: 'pointer' }, '&:enabled:hover::before, &:focus-visible::before': { height: 14 },
      '&::before': { content: '""', display: 'block', height: 8, borderRadius: .25, bgcolor: statusStyle[status].box,
        outline: playback === 'playing' ? '1px solid #fff' : undefined, outlineOffset: '-1px' } }} />;
});

const SpeechLine = memo(function SpeechLine(props: LineProps & { sentence: string; locked: boolean }) {
  const { t } = usePdfitI18n();
  const { id, index, sentence, locked, revision } = props;
  const { status, playback, cached } = useSpeechLine(props);
  const clearLabel = t(RSC.VIEWER_OCR_SPEECH_CACHE_DELETE_BUTTON);
  const activeRow = useRef<HTMLLIElement>(null);
  const active = playback === 'playing' || playback === 'paused';
  useLayoutEffect(() => {
    if (active) activeRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, revision]);
  return <Box component="li" ref={active ? activeRow : undefined}
    data-testid="page-speech-line" data-index={index} data-tts-state={status} data-playback-state={playback}
    aria-current={active ? 'true' : undefined}
    sx={{ borderRadius: .5, mb: .25, px: .5, bgcolor: active ? 'action.selected' : undefined,
      color: (theme) => status === 'requested' && theme.palette.mode === 'dark' ? theme.palette.warning.light : statusStyle[status].text,
      '&::marker': { fontVariantNumeric: 'tabular-nums' } }}>
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
      <Box dir="auto" title={t(statusStyle[status].label)}
        sx={{ minWidth: 0, overflowWrap: 'anywhere' }}><PdfitMarkdown body={sentence} /></Box>
      <IconButton size="small" aria-label={clearLabel} title={clearLabel} disabled={!cached || locked} onClick={() => {
        if (!id) return;
        pageOcrModel.resetSpeech();
        void script.clearAudio(id);
      }}><DeleteOutlineIcon fontSize="inherit" /></IconButton>
    </Box>
  </Box>;
});

function SpeechScriptEditor() {
  const { t } = usePdfitI18n();
  const { draft = [], pending } = script;
  const add = t(RSC.VIEWER_OCR_SPEECH_LINE_ADD_BUTTON);
  return <>
    <Box component="ol" sx={{ display: 'grid', gap: .5, mt: .5, mb: .5, paddingInlineStart: 3 }}>
      {draft.map(({ key }, index) => <SpeechDraftLine key={key} index={index} disabled={!!pending} />)}
    </Box>
    <PopupEditorActions>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: .5 }}>
        <IconButton size="small" aria-label={add} title={add} disabled={!!pending}
          onClick={() => script.insertLine(draft.length)}><AddIcon fontSize="small" /></IconButton>
        <Box sx={{ flex: 1 }} />
        <Button size="small" disabled={!!pending} onClick={script.cancel}>{t('cancel')}</Button>
        <SaveScript />
      </Box>
    </PopupEditorActions>
  </>;
}

function SaveScript() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(script.subscribe, script.getVersion, script.getVersion);
  return <Button size="small" disabled={!!script.pending || !script.canSave}
    onClick={() => void script.save()}>{t(script.pending === 'saving' ? 'saving' : 'save')}</Button>;
}

const SpeechDraftLine = memo(function SpeechDraftLine({ index, disabled }: { index: number; disabled: boolean }) {
  const { t } = usePdfitI18n();
  const readText = () => script.draft?.[index]?.text ?? '';
  const text = useSyncExternalStore(script.subscribe, readText, readText);
  const insert = t(RSC.VIEWER_OCR_SPEECH_LINE_INSERT_BUTTON);
  const remove = t(RSC.VIEWER_OCR_SPEECH_LINE_DELETE_BUTTON);
  return <Box component="li">
    <Box sx={{ display: 'flex', alignItems: 'center', gap: .5 }}>
      <TextField fullWidth size="small" value={text} autoFocus={index === 0 || text === ''}
        disabled={disabled} inputProps={{ 'aria-label': t(RSC.VIEWER_OCR_SPEECH_LINE_EDIT_LABEL, { line: index + 1 }), dir: 'auto' }}
        onChange={(event) => script.changeLine(index, event.target.value)} />
      <IconButton size="small" aria-label={insert} title={insert} disabled={disabled}
        onClick={() => script.insertLine(index)}><PlaylistAddIcon fontSize="small" /></IconButton>
      <IconButton size="small" aria-label={remove} title={remove} disabled={disabled}
        onClick={() => script.removeLine(index)}><DeleteOutlineIcon fontSize="small" /></IconButton>
    </Box>
  </Box>;
});
