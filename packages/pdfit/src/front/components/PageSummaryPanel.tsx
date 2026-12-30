import { PopupEditorActions, usePopupRequest } from './viewer-popup/Popup.js';
import { PdfitMarkdown } from './markdown/PdfitMarkdown.js';
import React, { memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Box, Button, CircularProgress, IconButton, Typography } from '@mui/material';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageSummaryModel as model } from '../model/pageSummary.js';
import { pageSpeechModel } from '../model/pageSpeech.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { DismissibleAlert } from './DismissibleAlert.js';
import { OcrTextActions } from './OcrTextPanel.js';
import { pageSpeechErrors } from './PageSpeechControls.js';
import { ViewerPopupText, popupTextFontSize } from './viewer-popup/ViewerPopupText.js';
import { RSC } from './resource.js';

export function SummaryActions() {
  useSyncExternalStore(model.subscribe, model.getPanelVersion, model.getPanelVersion);
  const { t } = usePdfitI18n();
  const label = t('edit');
  const text = model.value?.sentences.join('\n');
  return <>
    <OcrTextActions key={model.value?.scriptRevision} testId="page-summary" iconOnly
      state={text && !model.locked ? { status: 'done', text, source: 'summary' } : { status: 'unavailable' }} />
    <IconButton size="small" aria-label={label} title={label} disabled={!model.playable} onClick={model.edit}>
      <EditOutlinedIcon fontSize="small" />
    </IconButton>
  </>;
}

export function PageSummaryPanel({ bookKey }: { bookKey: string }) {
  useSyncExternalStore(model.subscribe, model.getPanelVersion, model.getPanelVersion);
  const { t } = usePdfitI18n();
  const { pending, error, value, status } = model;
  const missing = status?.missing ?? [];
  const { ask, dialog } = usePopupRequest();
  return <>
    {dialog}
    {error && <DismissibleAlert severity="warning" sx={{ mb: 1 }}>
      {t(error === 'changed' ? RSC.VIEWER_SUMMARY_CHANGED_ALERT : error.startsWith('llm_')
        ? pageSpeechErrors[error] : RSC.VIEWER_SUMMARY_FAILED_ALERT)}
    </DismissibleAlert>}
    {model.locked ? <SummaryEditor /> : <>
      {pending && <Box role="status" sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 1 }}>
        <CircularProgress size={16} />
        <Typography variant="body2">{t(pending === 'generating' ? RSC.VIEWER_SUMMARY_GENERATING_STATUS : RSC.VIEWER_OCR_CHECKING_STATUS)}</Typography>
      </Box>}
      {!!missing.length && <Typography variant="body2" role="status" sx={{ mb: 1 }} data-testid="page-summary-missing">
        {t(RSC.VIEWER_SUMMARY_MISSING_MESSAGE, { pages: missing.join(', ') })}
      </Typography>}
      {value && <>
        {value.context !== status?.context && !missing.length && <Typography variant="body2" role="status" sx={{ mb: 1 }}>
          {t(RSC.VIEWER_SUMMARY_STALE_MESSAGE)}
        </Typography>}
        <ViewerPopupText kind="ocr" bookKey={bookKey} sx={{ p: 1.25, pt: .25, border: 1, borderColor: 'divider',
          borderRadius: 1, bgcolor: 'action.hover' }}>
          <Box data-testid="page-summary-text" sx={{ fontSize: popupTextFontSize, lineHeight: 1.6, userSelect: 'text' }}>
            {value.sentences.map((sentence, index) => <SummaryLine key={value.lineIds[index]}
              revision={value.scriptRevision} sentence={sentence} index={index} />)}
          </Box>
        </ViewerPopupText>
      </>}
      {status && !pending && error !== 'changed' && <Button variant="outlined" size="small" data-testid="page-summary-generate"
        sx={{ alignSelf: 'flex-start', mt: value ? 1.5 : 0, textTransform: 'none' }} disabled={!!missing.length}
        onClick={async () => {
          if (!value || await ask(t(RSC.VIEWER_SUMMARY_REPLACE_MESSAGE))) void model.generate();
        }}>{t(value ? RSC.VIEWER_SUMMARY_REGENERATE_BUTTON : RSC.VIEWER_SUMMARY_GENERATE_BUTTON)}</Button>}
    </>}
  </>;
}

const SummaryLine = memo(function SummaryLine({ sentence, revision, index }: { sentence: string; revision: string; index: number }) {
  const read = () => pageSpeechModel.getLine(revision, index).playback;
  const playback = useSyncExternalStore(pageSpeechModel.subscribeLines, read, read);
  const active = playback === 'playing' || playback === 'paused';
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return <Box dir="auto" ref={ref} aria-current={active || undefined} data-playback-state={playback}
    sx={{ m: 0, mb: .75, borderRadius: .5, overflowWrap: 'anywhere',
      px: .75, mx: -.75, bgcolor: active ? 'action.selected' : undefined,
      borderInlineStart: '3px solid', borderColor: active ? 'primary.main' : 'transparent', color: 'text.primary' }}><PdfitMarkdown body={sentence} /></Box>;
});

function SummaryEditor() {
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { t } = usePdfitI18n();
  const saving = model.pending === 'saving';
  return <>
    <Box component="textarea" autoFocus dir="auto" aria-label={t(RSC.VIEWER_SUMMARY_EDITOR_LABEL)}
      value={model.draft} readOnly={saving} onChange={event => model.change(event.target.value)}
      sx={{ flex: 1, minHeight: 72, p: 1.25, resize: 'none', font: 'inherit', fontSize: '.875rem', lineHeight: 1.6,
        color: 'text.primary', bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 1 }} />
    <PopupEditorActions>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: .5, mt: 1 }}>
        <Button size="small" disabled={saving} onClick={() => void pageOcrModel.finishSummaryEdit(false)}>{t('cancel')}</Button>
        <Button size="small" variant="contained" disabled={saving || model.error === 'changed' || !model.draft?.trim()
          || model.draft === model.value?.sentences.join('\n')} onClick={() => void pageOcrModel.finishSummaryEdit(true)}>
          {t(saving ? 'saving' : 'save')}
        </Button>
      </Box>
    </PopupEditorActions>
  </>;
}
