import { DismissibleAlert } from './DismissibleAlert.js';
import React, { memo, useState, useSyncExternalStore } from 'react';
import { Box, Button, IconButton, Slider, Typography } from '@mui/material';
import { PopupPopover } from './viewer-popup/Popup.js';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import RecordVoiceOverOutlinedIcon from '@mui/icons-material/RecordVoiceOverOutlined';
import SpeedOutlinedIcon from '@mui/icons-material/SpeedOutlined';
import VolumeUpOutlinedIcon from '@mui/icons-material/VolumeUpOutlined';
import PauseOutlinedIcon from '@mui/icons-material/PauseOutlined';
import PlayArrowOutlinedIcon from '@mui/icons-material/PlayArrowOutlined';
import StopOutlinedIcon from '@mui/icons-material/StopOutlined';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { MAX_SPEECH_RATE, MIN_SPEECH_RATE, pageSpeechModel } from '../model/pageSpeech.js';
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
    ready: RSC.VIEWER_OCR_SPEECH_READ_BUTTON,
    playing: RSC.VIEWER_OCR_SPEECH_PAUSE_BUTTON,
    paused: RSC.VIEWER_OCR_SPEECH_RESUME_BUTTON,
    preparing: RSC.VIEWER_OCR_SPEECH_STOP_BUTTON,
  };
  const label = t(playback[status]);
  const icon = status === 'preparing' ? <StopOutlinedIcon fontSize="small" />
    : status === 'playing' ? <PauseOutlinedIcon fontSize="small" />
      : status !== 'paused' ? <RecordVoiceOverOutlinedIcon fontSize="small" /> : <PlayArrowOutlinedIcon fontSize="small" />;
  return <Button size="small" variant="contained" startIcon={icon} sx={{ flexShrink: 0, textTransform: 'none' }}
    data-testid={status === 'preparing' ? 'page-ocr-speech-stop' : 'page-ocr-speech'} disabled={locked}
    onClick={status === 'preparing' ? pageOcrModel.stopSpeech : status === 'playing' ? pageSpeechModel.pause : () => pageOcrModel.readAloud(onPage)}>
    {label}
  </Button>;
});

export const PageSpeechSettings = memo(function PageSpeechSettings() {
  const { t } = usePdfitI18n();
  const { subscribeSettings, getRate, getVolume } = pageSpeechModel;
  const volume = useSyncExternalStore(subscribeSettings, getVolume, getVolume);
  const rate = useSyncExternalStore(subscribeSettings, getRate, getRate);
  const slower = t(RSC.VIEWER_OCR_SPEECH_SLOWER_BUTTON);
  const faster = t(RSC.VIEWER_OCR_SPEECH_FASTER_BUTTON);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const volumeLabel = t(RSC.VIEWER_OCR_SPEECH_VOLUME_LABEL);
  return <Box sx={{ display: 'flex', alignItems: 'center', ml: 'auto', gap: .25, flexShrink: 0 }}>
    <IconButton size="small" aria-label={volumeLabel} title={volumeLabel} aria-expanded={!!anchor}
      onClick={event => setAnchor(event.currentTarget)}>
      <VolumeUpOutlinedIcon fontSize="small" />
    </IconButton>
    <PopupPopover popupTitle={volumeLabel} open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
      onKeyDown={event => event.stopPropagation()} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      transformOrigin={{ vertical: 'top', horizontal: 'center' }}>
      <Box sx={{ height: 128, py: 2.5, px: 1, display: 'flex', justifyContent: 'center' }}>
        <Slider size="small" orientation="vertical" aria-label={volumeLabel} value={volume}
          onChange={(_, value) => { if (typeof value === 'number') pageSpeechModel.setVolume(value); }} />
      </Box>
    </PopupPopover>
    <SpeedOutlinedIcon fontSize="small" sx={{ ml: .75 }} />
    <IconButton size="small" aria-label={slower} title={slower} disabled={rate <= MIN_SPEECH_RATE}
      onClick={() => pageSpeechModel.changeRate(-1)} sx={{ p: .25 }}>
      <ChevronLeftIcon fontSize="small" />
    </IconButton>
    <Typography component="span" variant="body2" aria-live="polite"
      sx={{ minWidth: '3ch', textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{rate.toFixed(1)}</Typography>
    <IconButton size="small" aria-label={faster} title={faster} disabled={rate >= MAX_SPEECH_RATE}
      onClick={() => pageSpeechModel.changeRate(1)} sx={{ p: .25 }}>
      <ChevronRightIcon fontSize="small" />
    </IconButton>
  </Box>;
});

export const PageSpeechProgress = memo(function PageSpeechProgress() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getVersion, pageSpeechModel.getVersion);
  const readProgress = () => pageSpeechModel.state.status === 'preparing' ? pageSpeechModel.getLineVersion() : 0;
  useSyncExternalStore(pageSpeechModel.subscribeLines, readProgress, readProgress);
  const state = pageSpeechModel.state;
  const hasScript = useSyncExternalStore(pageSpeechScriptModel.subscribe, pageSpeechScriptModel.getHasScript, pageSpeechScriptModel.getHasScript);
  if (state.status !== 'preparing') return null;
  const progress = pageSpeechModel.audioProgress;
  const label = pageSpeechModel.getAwaitingScript() && !hasScript
    ? RSC.VIEWER_OCR_SPEECH_SCRIPT_GENERATING_STATUS
    : progress ? RSC.VIEWER_OCR_SPEECH_GENERATING_STATUS : RSC.VIEWER_OCR_SPEECH_PREPARING_STATUS;
  return <Typography variant="caption" color="text.secondary" role="status" dir="auto"
    sx={{ maxWidth: hasScript ? '55%' : undefined, overflowWrap: 'anywhere', py: .5 }}>
    {t(label)}
    {progress ? ` ${progress.received}/${progress.total}` : null}
  </Typography>;
});

export const PageSpeechAlert = memo(function PageSpeechAlert() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageSpeechModel.subscribe, pageSpeechModel.getVersion, pageSpeechModel.getVersion);
  const state = pageSpeechModel.state;
  if (state.status !== 'failed') return null;
  return <DismissibleAlert severity={state.error === 'no_text' ? 'info' : 'warning'} sx={{ mx: 1, my: .5 }}>
    {t(pageSpeechErrors[state.error])}
  </DismissibleAlert>;
});
