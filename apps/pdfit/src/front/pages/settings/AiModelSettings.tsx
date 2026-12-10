import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField } from '@mui/material';
import { usePdfitI18n } from '@pdfit/pdfit/client/service';
import { AI_MODEL_MAX_TIMEOUT_MINUTES, DEFAULT_AI_MODEL_ROLES, isAiMediaModel, isAiModelConcurrency, isAiModelTimeoutMinutes, MAX_AI_MODEL_CONCURRENCY, MEDIA_MODEL_LIMIT, MEDIA_MODEL_ROLES, MEDIA_MODEL_TEXT_LIMIT } from '@pdfit/pdfit/common/protocol/ai-model';
import { isEmbeddingModel, type EmbeddingModel, type ModelChoice } from '@pdfit/pdfit/common/protocol/embedding-search';
import type { AiServer } from '../../api/settings';
import { CandidateDraft, DefaultModelsModel } from './aiModelSettingsModel';
import { defaultModelLabels, mediaModelLabels, addMediaModelLabels, settingsKeys as keys } from './resource';

const choiceValue = (choice: ModelChoice | null) => choice ? `${choice.serverId}:${choice.modelId}` : '';

export function DefaultModelSelects({ servers }: { servers: AiServer[] }) {
  const { t } = usePdfitI18n();
  const [model] = useState(() => new DefaultModelsModel());
  useSyncExternalStore(model.subscribe, model.getVersion);
  useEffect(() => { void model.load(); }, [model]);
  return <Stack spacing={1.5} sx={{ mb: 2 }}>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
      {DEFAULT_AI_MODEL_ROLES.map((role) => {
        const options = servers.flatMap((server) => {
          const candidates = role === 'llm' ? server.llmCandidates : role === 'embedding' ? server.embeddingCandidates
            : server.mediaCandidates.filter((candidate) => candidate.role === role);
          return candidates.flatMap((candidate) => {
            if (!candidate.id) return [];
            const voice = 'voice' in candidate && candidate.voice ? ` · ${candidate.voice}` : '';
            return [{ name: `${server.name} · ${candidate.name}${voice}`, serverId: server.id, modelId: candidate.id }];
          });
        });
        const settings = model.defaults;
        const selected = choiceValue(settings?.[role] ?? null);
        const legacy = role === 'llm' && settings && !settings.llmExplicit;
        const value = legacy ? 'legacy' : options.some((option) => choiceValue(option) === selected) ? selected : '';
        const label = t(defaultModelLabels[role]);
        const concurrency = model.limitValue(role, 'concurrency');
        const timeout = model.limitValue(role, 'timeoutMinutes');
        const validConcurrency = isAiModelConcurrency(Number(concurrency));
        const validTimeout = isAiModelTimeoutMinutes(Number(timeout));
        const changed = Number(concurrency) !== settings?.concurrency[role] || Number(timeout) !== settings?.timeoutMinutes[role];
        const disabled = model.pending || !settings;
        return <Stack key={role} spacing={1}>
          <TextField select fullWidth size="small" label={label} value={value} disabled={disabled} onChange={(event) => {
              const option = options.find((item) => choiceValue(item) === event.target.value);
              const choice = option ? { serverId: option.serverId, modelId: option.modelId } : null;
              void model.update({ role, choice });
            }}>
            {legacy && <MenuItem value="legacy" disabled>{t(keys.legacyDefault)}{options[0] ? ` · ${options[0].name}` : ''}</MenuItem>}
            <MenuItem value="">{t(keys.noDefaultModel)}</MenuItem>
            {options.map((option) => <MenuItem key={choiceValue(option)} value={choiceValue(option)}>{option.name}</MenuItem>)}
          </TextField>
          <Box component="form" sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto', gap: 0.5 }} onSubmit={(event) => {
            event.preventDefault();
            void model.saveLimits(role);
          }}>
            <TextField fullWidth size="small" type="number" label={t(keys.modelConcurrency)} value={concurrency}
              inputProps={{ min: 1, max: MAX_AI_MODEL_CONCURRENCY, step: 1, 'aria-label': `${label} · ${t(keys.modelConcurrency)}` }}
              disabled={disabled} error={Boolean(settings && !validConcurrency)} onChange={(event) => model.editLimit(role, 'concurrency', event.target.value)} />
            <TextField fullWidth size="small" type="number" label={t(keys.requestTimeoutMinutes)} value={timeout}
              inputProps={{ min: 1, max: AI_MODEL_MAX_TIMEOUT_MINUTES, step: 1, 'aria-label': `${label} · ${t(keys.requestTimeoutMinutes)}` }}
              disabled={disabled} error={Boolean(settings && !validTimeout)} onChange={(event) => model.editLimit(role, 'timeoutMinutes', event.target.value)} />
            <Button type="submit" disabled={disabled || !validConcurrency || !validTimeout || !changed}>
              {t(keys.save)}
            </Button>
          </Box>
        </Stack>;
      })}
    </Box>
    {model.error && <Alert severity="error">{t(keys.modelError)}</Alert>}
  </Stack>;
}

const NUMBERS = [ ['dimensions', keys.dimensions], ['indexDimensions', keys.indexDimensions],
  ['embeddingConcurrency', keys.batchWidth], ['maxInputTokens', keys.maxInput] ] as const;
const TEXT = [ ['revision', keys.revision], ['documentPrefix', keys.documentPrefix], ['queryPrefix', keys.queryPrefix] ] as const;

export function ModelCandidatesEditor({ draft }: { draft: CandidateDraft }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(draft.subscribe, draft.getVersion);
  return <Stack spacing={1.5}>
    {draft.llm.map((model, index) => <Stack direction="row" spacing={1} key={index}>
      <TextField fullWidth size="small" required label={t('llmModel')} value={model.name} error={!model.name.trim()}
        inputProps={{ maxLength: 300 }} onChange={(event) => draft.setLlm(index, event.target.value)} />
      <Button onClick={() => draft.removeLlm(index)}>{t('delete')}</Button>
    </Stack>)}
    <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => draft.addLlm()}>{t(keys.addLlm)}</Button>
    {draft.embedding.map((model, index) => <Stack key={index} spacing={1.5} sx={{ p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Stack direction="row" spacing={1}>
        <TextField fullWidth size="small" required label={t('embeddingModel')} value={model.name} error={!model.name.trim()}
          inputProps={{ maxLength: 300 }}
          onChange={(event) => draft.setEmbedding(index, { name: event.target.value })} />
        <Button onClick={() => draft.removeEmbedding(index)}>{t('delete')}</Button>
      </Stack>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
        {NUMBERS.map(([field, key]) => <TextField key={field} fullWidth size="small" type="number" inputProps={{ min: 1, step: 1 }}
          label={t(key)} value={model[field] || ''} onChange={(event) => draft.setEmbedding(index, { [field]: Number(event.target.value) })} />)}
      </Box>
      <FormControlLabel label={t(keys.mr)} control={<Checkbox checked={model.matryoshka}
        onChange={(event) => draft.setEmbedding(index, { matryoshka: event.target.checked })} />} />
      {TEXT.map(([field, key]) => <TextField key={field} fullWidth size="small" label={t(key)} value={model[field]}
        onChange={(event) => draft.setEmbedding(index, { [field]: event.target.value } satisfies Partial<EmbeddingModel>)} />)}
      {!isEmbeddingModel(model) && <Alert severity="error">{t(keys.invalidEmbedding)}</Alert>}
    </Stack>)}
    {draft.embedding.length > 0 && <Alert severity="info">{t(keys.modelNotice)}</Alert>}
    <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => draft.addEmbedding()}>{t(keys.addEmbedding)}</Button>
  </Stack>;
}

export function MediaModelCandidatesEditor({ draft }: { draft: CandidateDraft }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(draft.subscribe, draft.getVersion);
  return <Stack spacing={1}>
    {draft.media.map((model, index) => <Stack key={index} spacing={1}>
      <Stack direction="row" spacing={1}>
        <TextField fullWidth size="small" required label={t(mediaModelLabels[model.role])} value={model.name}
          error={!isAiMediaModel(model)} inputProps={{ maxLength: MEDIA_MODEL_TEXT_LIMIT }}
          onChange={(event) => draft.setMediaName(index, event.target.value)} />
        <Button onClick={() => draft.removeMedia(index)}>{t('delete')}</Button>
      </Stack>
      {model.role === 'tts' && <TextField fullWidth size="small" label={t(keys.ttsVoice)}
        value={model.voice ?? ''} helperText={t(keys.ttsVoiceHelp)} inputProps={{ maxLength: MEDIA_MODEL_TEXT_LIMIT }}
        onChange={(event) => draft.setMediaVoice(index, event.target.value)} />}
    </Stack>)}
    <Stack direction="row" flexWrap="wrap" useFlexGap spacing={0.5}>
      {MEDIA_MODEL_ROLES.map((role) => <Button key={role} size="small" disabled={draft.media.length >= MEDIA_MODEL_LIMIT}
        onClick={() => draft.addMedia(role)}>{t(addMediaModelLabels[role])}</Button>)}
    </Stack>
  </Stack>;
}
