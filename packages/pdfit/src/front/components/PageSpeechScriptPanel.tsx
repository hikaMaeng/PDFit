import React, { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { pageSpeechScriptModel as script } from '../model/pageSpeechScript.js';
import { pageSpeechModel, type SpeechLinePlayback, type SpeechSynthesisState } from '../model/pageSpeech.js';
import { pageSpeechErrors } from './PageSpeechControls.js';
import { RSC } from './resource.js';

const synthesisLabels = {
  pending: RSC.VIEWER_OCR_SPEECH_LINE_PENDING_STATUS,
  requested: RSC.VIEWER_OCR_SPEECH_LINE_REQUESTED_STATUS,
  received: RSC.VIEWER_OCR_SPEECH_LINE_RECEIVED_STATUS,
  failed: RSC.VIEWER_OCR_SPEECH_LINE_FAILED_STATUS,
  cancelled: RSC.VIEWER_OCR_SPEECH_LINE_CANCELLED_STATUS,
} satisfies Record<SpeechSynthesisState, RSC>;

const playbackLabels = {
  playing: RSC.VIEWER_OCR_SPEECH_LINE_PLAYING_STATUS,
  paused: RSC.VIEWER_OCR_SPEECH_LINE_PAUSED_STATUS,
  played: RSC.VIEWER_OCR_SPEECH_LINE_PLAYED_STATUS,
} satisfies Record<SpeechLinePlayback, RSC>;

function SpeechLines({ sentences, revision }: { sentences: string[]; revision: string | null }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribeLines, pageSpeechModel.getLineVersion, pageSpeechModel.getLineVersion);
  const list = useRef<HTMLOListElement>(null);
  const lines = sentences.map((sentence, index) => ({ sentence, ...pageSpeechModel.getLine(revision, index) }));
  const current = lines.findIndex(({ playback }) => playback === 'playing' || playback === 'paused');
  useLayoutEffect(() => {
    const container = list.current;
    const row = container?.children[current];
    if (!container || !row) return;
    const visible = container.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (bounds.top < visible.top || bounds.bottom > visible.bottom) container.scrollTop += bounds.top - visible.top;
  }, [current, revision]);
  return <Box component="ol" ref={list} sx={{ maxHeight: 176, overflow: 'auto', mt: 0, mb: .5, paddingInlineStart: 3 }}>
    {lines.map(({ sentence, synthesis, playback }, index) => {
      const active = index === current;
      return <Box component="li" key={index}
        data-testid="page-speech-line" data-index={index} data-tts-state={synthesis} data-playback-state={playback}
        aria-current={active ? 'true' : undefined}
        sx={{
          borderRadius: .5, mb: .25, px: .5, py: .25, bgcolor: active ? 'action.selected' : undefined,
          '&::marker': { color: active ? 'primary.main' : 'text.secondary', fontVariantNumeric: 'tabular-nums' },
        }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }}>
          <Box component="span" dir="auto" sx={{ minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{sentence}</Box>
          <Box sx={{ flexShrink: 0, textAlign: 'end', whiteSpace: 'nowrap' }}>
            <Typography component="span" variant="caption" color={synthesis === 'failed' ? 'error.main' : 'text.secondary'}>
              {t(synthesisLabels[synthesis])}
            </Typography>
            {playback && <Typography component="span" variant="caption"
              color={active ? 'primary.main' : 'text.secondary'} sx={{ display: 'block', fontWeight: active ? 700 : undefined }}>
              {t(playbackLabels[playback])}
            </Typography>}
          </Box>
        </Box>
      </Box>;
    })}
  </Box>;
}

export function PageSpeechScriptPanel() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(script.subscribe, script.getVersion, script.getVersion);
  const { value, pending, confirming, draft, error } = script;
  const sentences = value?.sentences;
  const editing = draft !== undefined;
  const editLabel = t(RSC.VIEWER_OCR_SPEECH_SCRIPT_EDIT_BUTTON);
  const deleteLabel = t(RSC.VIEWER_OCR_SPEECH_SCRIPT_DELETE_BUTTON);
  return <Box component="details" data-testid="page-speech-script"
    onToggle={(event) => { if (event.currentTarget.open) void script.load(); }}
    data-source={sentences ? script.cached ? 'cache' : 'prepared' : undefined}
    sx={{ mx: 2, my: .5, fontSize: '0.875rem', flexShrink: 0, maxHeight: '55%', overflow: 'auto' }}>
    <summary>{t(RSC.VIEWER_OCR_SPEECH_SCRIPT)}</summary>
    {error ? <Alert severity="warning" sx={{ my: .5 }}>{t(error === 'speech_failed' || error === 'invalid'
      ? RSC.VIEWER_OCR_SPEECH_SCRIPT_FAILED_ALERT : pageSpeechErrors[error])}</Alert> : null}
    {pending === 'loading' || pending === 'generating' ? <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
      <CircularProgress size={14} aria-hidden="true" />
      {t(RSC.VIEWER_OCR_SPEECH_SCRIPT_LOADING_STATUS)}
    </Box> : null}
    {editing ? <>
      <TextField multiline autoFocus minRows={2} maxRows={5} fullWidth size="small"
        label={t(RSC.VIEWER_OCR_SPEECH_SCRIPT)} value={draft} disabled={!!pending}
        onChange={(event) => script.changeDraft(event.target.value)} sx={{ mt: 1 }} />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: .5 }}>
        <Button size="small" disabled={!!pending} onClick={script.cancel}>{t('cancel')}</Button>
        <Button size="small" disabled={!!pending || !draft.trim() || draft === sentences?.join('\n')}
          onClick={() => void script.save()}>{t(pending === 'saving' ? 'saving' : 'save')}</Button>
      </Box>
    </> : confirming ? <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: .5 }}>
      <Typography variant="body2" sx={{ flex: 1 }}>{t(RSC.VIEWER_OCR_SPEECH_SCRIPT_DELETE_MESSAGE)}</Typography>
      <Button size="small" disabled={!!pending} onClick={script.cancel}>{t('cancel')}</Button>
      <Button size="small" color="error" disabled={!!pending} onClick={() => void script.remove()}>{t('delete')}</Button>
    </Box> : sentences ? <>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <IconButton size="small" aria-label={editLabel} title={editLabel} disabled={!!pending} onClick={() => {
          pageOcrModel.resetSpeechForScriptEdit();
          script.beginEdit();
        }}><EditOutlinedIcon fontSize="small" /></IconButton>
        <IconButton size="small" color="error" aria-label={deleteLabel} title={deleteLabel} disabled={!!pending} onClick={() => {
          pageOcrModel.resetSpeechForScriptEdit();
          script.confirmDelete();
        }}><DeleteOutlineIcon fontSize="small" /></IconButton>
      </Box>
      {sentences.length ? <SpeechLines sentences={sentences} revision={value?.scriptRevision ?? null} />
        : <Typography variant="body2">{t(RSC.VIEWER_OCR_SPEECH_EMPTY_MESSAGE)}</Typography>}
    </> : !pending ? <Button size="small" onClick={() => void script.generate()}>{t(RSC.VIEWER_OCR_SPEECH_SCRIPT_GENERATE_BUTTON)}</Button> : null}
  </Box>;
}
