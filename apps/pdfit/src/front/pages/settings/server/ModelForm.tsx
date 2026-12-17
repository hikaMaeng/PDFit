import { Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { maxReasoningReserve } from '@pdfit/pdfit/common/protocol/embedding-search';
import { IMAGE_QUALITIES, MEDIA_MODEL_TEXT_LIMIT } from '@pdfit/pdfit/common/protocol/ai-model';
import { BOOK_BOT_MIN_CONTEXT_TOKENS, BOOK_BOT_MAX_CONTEXT_TOKENS } from '@pdfit/pdfit/common/protocol/book-bot';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { mediaModelLabels, settingsKeys as keys } from '../resource';
import { validDraft, type ModelDraft, type ServerEditor } from './editor';

const numbers = [['dimensions', keys.dimensions], ['indexDimensions', keys.indexDimensions],
  ['embeddingConcurrency', keys.batchWidth], ['maxInputTokens', keys.maxInput]] as const;
const textFields = [['revision', keys.revision, 100], ['documentPrefix', keys.documentPrefix, 256], ['queryPrefix', keys.queryPrefix, 256]] as const;
const grid = { display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.75 };

export function ModelForm({ editor, row }: { editor: ServerEditor; row: ModelDraft }) {
  const { t } = usePdfitI18n();
  const change = (values: Partial<ModelDraft>) => editor.drafts.change(values, row);
  const label = row.role === 'llm' ? 'llmModel' : row.role === 'embedding' ? 'embeddingModel' : mediaModelLabels[row.role];
  const valid = validDraft(row);
  const temperature = (row.role === 'llm' || row.role === 'ocr') && <TextField size="small" type="number"
    label={t(keys.temperature)} inputProps={{ min: 0, max: 2, step: 'any' }} placeholder={t(keys.auto)}
    value={row.temperature ?? ''} onChange={e => change({ temperature: e.target.value ? Number(e.target.value) : undefined })} />;
  return <Stack component="form" spacing={1.75} sx={{ p: 2, borderRadius: 1, border: 1, borderColor: 'divider' }}
    onSubmit={event => { event.preventDefault(); if (valid) void editor.save(row); }}>
    <Box component="fieldset" disabled={editor.pending} sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
      <Stack spacing={1.75}>
        <TextField required size="small" label={t(label)} value={row.name} autoFocus={!row.id}
          inputProps={{ maxLength: MEDIA_MODEL_TEXT_LIMIT }} onChange={e => change({ name: e.target.value })} />
        {row.role === 'llm' && <>
          <Box sx={grid}>
            <TextField size="small" type="number" label={t(keys.context)} value={row.contextTokens ?? ''}
              inputProps={{ min: BOOK_BOT_MIN_CONTEXT_TOKENS, max: BOOK_BOT_MAX_CONTEXT_TOKENS }}
              placeholder={String(BOOK_BOT_MIN_CONTEXT_TOKENS)}
              onChange={e => change({ contextTokens: e.target.value ? Number(e.target.value) : null })} />
            {temperature}
            <TextField select size="small" label={t(keys.reasoning)} value={String(row.reasoning ?? 'auto')}
              onChange={e => change({ reasoning: e.target.value === 'auto' ? undefined : e.target.value === 'true',
                reasoningReserve: e.target.value === 'true' ? 2048 : undefined })}>
              <MenuItem value="auto">{t(keys.auto)}</MenuItem>
              <MenuItem value="true">{t(keys.on)}</MenuItem>
              <MenuItem value="false">{t(keys.off)}</MenuItem>
            </TextField>
            {row.reasoning && <TextField required size="small" type="number" label={t(keys.reserve)}
              inputProps={{ min: 1, max: maxReasoningReserve(row.contextTokens) }} value={row.reasoningReserve || ''}
              onChange={e => change({ reasoningReserve: Number(e.target.value) })} />}
          </Box>
          {row.reasoning && <Typography variant="caption" color="text.secondary">{t(keys.reserveNote)}</Typography>}
        </>}
        {row.role === 'embedding' && <>
          <Box sx={grid}>
            {numbers.map(([field, key]) => <TextField key={field} required size="small" type="number"
              inputProps={{ min: 1, step: 1 }} label={t(key)} value={row[field] || ''}
              onChange={e => change({ [field]: Number(e.target.value) })} />)}
          </Box>
          <FormControlLabel label={t(keys.mr)} control={<Checkbox checked={row.matryoshka}
            onChange={e => change({ matryoshka: e.target.checked })} />} />
          {textFields.map(([field, key, maxLength]) => <TextField key={field} size="small" label={t(key)}
            value={row[field]} inputProps={{ maxLength }} onChange={e => change({ [field]: e.target.value })} />)}
        </>}
        {row.role === 'ocr' && temperature}
        {(row.role === 'image' || row.role === 'imageEdit') && <TextField size="small" select
          label={t(keys.quality)} value={row.quality ?? 'inherit'}
          onChange={e => change({ quality: IMAGE_QUALITIES.find(q => q === e.target.value) })}>
          <MenuItem value="inherit">{t(keys.auto)}</MenuItem>
          {IMAGE_QUALITIES.map(q => <MenuItem key={q} value={q}>{q}</MenuItem>)}
        </TextField>}
        {row.role === 'imageEdit' && <FormControlLabel label={t(keys.useForEdits)} control={<Checkbox
          checked={!!row.useForEdits} onChange={e => change({ useForEdits: e.target.checked })} />} />}
        {row.role === 'video' && <TextField size="small" type="number" label={t(keys.duration)}
          inputProps={{ min: 1 }} value={row.durationSeconds ?? ''}
          onChange={e => change({ durationSeconds: e.target.value ? Number(e.target.value) : undefined })} />}
        {row.role === 'tts' && <TextField size="small" label={t(keys.ttsVoice)} value={row.voice ?? ''}
          helperText={t(keys.ttsVoiceHelp)} inputProps={{ maxLength: MEDIA_MODEL_TEXT_LIMIT }}
          onChange={e => change({ voice: e.target.value })} />}
      </Stack>
    </Box>
    {!valid && row.name.trim() && <DismissibleAlert severity="error">{t(row.role === 'embedding' ? keys.invalidEmbedding : keys.invalidModel)}</DismissibleAlert>}
    <Stack direction="row" spacing={1} justifyContent="flex-end">
      <Button size="small" disabled={editor.pending} onClick={() => editor.drafts.cancel(row.role)}>{t('cancel')}</Button>
      <Button size="small" variant="contained" type="submit" disabled={editor.pending || !valid}>{t(keys.save)}</Button>
    </Stack>
  </Stack>;
}
