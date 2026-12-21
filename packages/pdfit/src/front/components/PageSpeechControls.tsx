import { DismissibleAlert } from './DismissibleAlert.js';
import React, { memo, useSyncExternalStore } from 'react';
import { IconButton, Typography } from '@mui/material';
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
  llm_access_denied: RSC.VIEWER_OCR_SPEECH_LLM_ACCESS_ALERT,
  llm_unavailable: RSC.VIEWER_OCR_SPEECH_LLM_UNAVAILABLE_ALERT,
  script_unavailable: RSC.VIEWER_OCR_SPEECH_SCRIPT_UNAVAILABLE_ALERT,
  extraction_failed: RSC.VIEWER_OCR_SPEECH_EXTRACT_ALERT,
  speech_failed: RSC.VIEWER_OCR_SPEECH_FAILED_ALERT,
} satisfies Record<PageSpeechError, RSC>;

export const PageSpeechButton = memo(function PageSpeechButton({ following = false, onPage }: { following?: boolean; onPage: (page: number) => void }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getVersion, pageSpeechModel.getVersion);
  const locked = useSyncExternalStore(pageSpeechScriptModel.subscribe, pageSpeechScriptModel.getLocked, pageSpeechScriptModel.getLocked);
  const status = following ? 'preparing' : pageSpeechModel.state.status;
  const playback = {
    idle: RSC.VIEWER_OCR_SPEECH_READ_BUTTON,
    failed: RSC.VIEWER_OCR_SPEECH_READ_BUTTON,
    ready: RSC.VIEWER_OCR_SPEECH_PLAY_BUTTON,
    playing: RSC.VIEWER_OCR_SPEECH_PAUSE_BUTTON,
    paused: RSC.VIEWER_OCR_SPEECH_RESUME_BUTTON,
    preparing: RSC.VIEWER_OCR_SPEECH_STOP_BUTTON,
  };
  const label = t(playback[status]);
  const icon = status === 'preparing' ? <StopOutlinedIcon fontSize="small" />
    : status === 'playing' ? <PauseOutlinedIcon fontSize="small" />
      : status === 'idle' || status === 'failed' ? <VolumeUpOutlinedIcon fontSize="small" /> : <PlayArrowOutlinedIcon fontSize="small" />;
  return <IconButton size="small" aria-label={label} title={label}
    data-testid={status === 'preparing' ? 'page-ocr-speech-stop' : 'page-ocr-speech'} disabled={locked}
    onClick={status === 'preparing' ? pageOcrModel.stopSpeech : status === 'playing' ? pageSpeechModel.pause : () => pageOcrModel.readAloud(onPage)}>
    {icon}
  </IconButton>;
});

export const PageSpeechFeedback = memo(function PageSpeechFeedback() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getVersion, pageSpeechModel.getVersion);
  const readProgress = () => pageSpeechModel.state.status === 'preparing' ? pageSpeechModel.getLineVersion() : 0;
  useSyncExternalStore(pageSpeechModel.subscribeLines, readProgress, readProgress);
  const state = pageSpeechModel.state;
  const progress = state.status === 'preparing' ? pageSpeechModel.audioProgress : undefined;
  return <>
    {state.status === 'preparing' ? <Typography variant="caption" color="text.secondary" role="status" sx={{ px: 2, py: .5 }}>
      {t(RSC.VIEWER_OCR_SPEECH_PREPARING_STATUS)}
      {progress ? ` ${progress.received}/${progress.total}` : null}
    </Typography> : null}
    {state.status === 'failed' ? <DismissibleAlert severity={state.error === 'no_text' ? 'info' : 'warning'} sx={{ mx: 1, my: .5 }}>
      {t(pageSpeechErrors[state.error])}
    </DismissibleAlert> : null}
  </>;
});
