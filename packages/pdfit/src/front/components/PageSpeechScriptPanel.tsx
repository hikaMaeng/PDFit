import React, { useSyncExternalStore } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { pageSpeechScriptModel as script } from '../model/pageSpeechScript.js';
import { pageSpeechErrors } from './PageSpeechControls.js';
import { RSC } from './resource.js';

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
      {sentences.length ? <Box component="ol" sx={{ maxHeight: 144, overflow: 'auto', mt: 0, mb: .5, paddingInlineStart: 3, whiteSpace: 'pre-wrap' }}>
        {sentences.map((sentence, index) => <li key={index} dir="auto">{sentence}</li>)}
      </Box> : <Typography variant="body2">{t(RSC.VIEWER_OCR_SPEECH_EMPTY_MESSAGE)}</Typography>}
    </> : !pending ? <Button size="small" onClick={() => void script.generate()}>{t(RSC.VIEWER_OCR_SPEECH_SCRIPT_GENERATE_BUTTON)}</Button> : null}
  </Box>;
}
