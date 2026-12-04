import React, { useSyncExternalStore } from 'react';
import { Alert, Button, CircularProgress, Typography } from '@mui/material';
import VolumeUpOutlinedIcon from '@mui/icons-material/VolumeUpOutlined';
import PauseOutlinedIcon from '@mui/icons-material/PauseOutlined';
import PlayArrowOutlinedIcon from '@mui/icons-material/PlayArrowOutlined';
import StopOutlinedIcon from '@mui/icons-material/StopOutlined';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { pageSpeechModel } from '../model/pageSpeech.js';
import { pageSpeechScriptModel } from '../model/pageSpeechScript.js';
import type { PageSpeechError } from '../../common/protocol/ocr/speech.js';
import { RSC } from './resource.js';

export const pageSpeechErrors = {
  invalid: RSC.VIEWER_OCR_SPEECH_FAILED_ALERT,
  changed: RSC.VIEWER_OCR_SPEECH_CHANGED_ALERT,
  no_text: RSC.VIEWER_OCR_SPEECH_EMPTY_MESSAGE,
  too_long: RSC.VIEWER_OCR_SPEECH_LENGTH_ALERT,
  llm_missing: RSC.VIEWER_OCR_SPEECH_LLM_ALERT,
  tts_missing: RSC.VIEWER_OCR_SPEECH_TTS_ALERT,
  extraction_failed: RSC.VIEWER_OCR_SPEECH_EXTRACT_ALERT,
  speech_failed: RSC.VIEWER_OCR_SPEECH_FAILED_ALERT,
} satisfies Record<PageSpeechError, RSC>;

export function PageSpeechButton({ following = false, onPage }: { following?: boolean; onPage: (page: number) => void }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getVersion, pageSpeechModel.getVersion);
  useSyncExternalStore(pageSpeechScriptModel.subscribe, pageSpeechScriptModel.getVersion, pageSpeechScriptModel.getVersion);
  const status = following ? 'preparing' : pageSpeechModel.state.status;
  const stop = t(RSC.VIEWER_OCR_SPEECH_STOP_BUTTON);
  const active = pageSpeechModel.receivingAudio || status === 'preparing' || status === 'playing' || status === 'paused';
  const playback = {
    idle: RSC.VIEWER_OCR_SPEECH_READ_BUTTON,
    failed: RSC.VIEWER_OCR_SPEECH_READ_BUTTON,
    ready: RSC.VIEWER_OCR_SPEECH_PLAY_BUTTON,
    playing: RSC.VIEWER_OCR_SPEECH_PAUSE_BUTTON,
    paused: RSC.VIEWER_OCR_SPEECH_RESUME_BUTTON,
  };
  const label = status === 'preparing' ? '' : t(playback[status]);
  return <>
    {status !== 'preparing' ? <Button size="small" aria-label={label} title={label} data-testid="page-ocr-speech"
      disabled={pageSpeechScriptModel.locked}
      startIcon={status === 'playing' ? <PauseOutlinedIcon fontSize="small" />
        : status === 'idle' || status === 'failed' ? <VolumeUpOutlinedIcon fontSize="small" /> : <PlayArrowOutlinedIcon fontSize="small" />}
      onClick={status === 'playing' ? pageSpeechModel.pause : () => pageOcrModel.readAloud(onPage)}>
      <span className="ocr-action-label">{label}</span>
    </Button> : null}
    {active ? <Button size="small" aria-label={stop} title={stop} data-testid="page-ocr-speech-stop"
      startIcon={status === 'preparing' ? <CircularProgress size={14} /> : <StopOutlinedIcon fontSize="small" />}
      onClick={pageOcrModel.stopSpeech}>
      <span className="ocr-action-label">{stop}</span>
    </Button> : null}
  </>;
}

export function PageSpeechFeedback() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getVersion, pageSpeechModel.getVersion);
  useSyncExternalStore(pageSpeechModel.subscribeLines, pageSpeechModel.getLineVersion, pageSpeechModel.getLineVersion);
  const state = pageSpeechModel.state;
  const progress = pageSpeechModel.audioProgress;
  return <>
    {state.status === 'preparing' ? <Typography variant="caption" color="text.secondary" role="status" sx={{ px: 2, py: .5 }}>
      {t(RSC.VIEWER_OCR_SPEECH_PREPARING_STATUS)}
      {progress ? ` ${progress.received}/${progress.total}` : null}
    </Typography> : null}
    {state.status === 'failed' ? <Alert severity={state.error === 'no_text' ? 'info' : 'warning'} sx={{ mx: 1, my: .5 }}>
      {t(pageSpeechErrors[state.error])}
    </Alert> : null}
  </>;
}
