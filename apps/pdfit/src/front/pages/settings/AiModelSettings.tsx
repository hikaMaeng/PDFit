import { useSyncExternalStore } from 'react';
import { Box, Button, MenuItem, Stack, TextField } from '@mui/material';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { type DefaultAiModelRole, AI_MODEL_MAX_TIMEOUT_MINUTES, DEFAULT_AI_MODEL_ROLES, isAiModelConcurrency, isAiModelTimeoutMinutes, MAX_AI_MODEL_CONCURRENCY } from '@pdfit/pdfit/common/protocol/ai-model';
import { type ModelChoice } from '@pdfit/pdfit/common/protocol/embedding-search';
import type { AiServer } from '../../api/settings';
import { DefaultModelsModel } from './aiModelSettingsModel';
import { defaultModelLabels, settingsKeys as keys } from './resource';

const choiceValue = (choice: ModelChoice | null) => choice ? `${choice.serverId}:${choice.modelId}` : '';

function RoleLimits({ model, role, disabled }: { model: DefaultModelsModel; role: DefaultAiModelRole; disabled: boolean }) {
  const { t } = usePdfitI18n();
  const label = t(defaultModelLabels[role]);
  const settings = model.defaults;
  const concurrency = useSyncExternalStore(model.subscribe, () => model.limitValue(role, 'concurrency'));
  const timeout = useSyncExternalStore(model.subscribe, () => model.limitValue(role, 'timeoutMinutes'));
  const validConcurrency = isAiModelConcurrency(Number(concurrency));
  const validTimeout = isAiModelTimeoutMinutes(Number(timeout));
  const changed = Number(concurrency) !== settings?.concurrency[role] || Number(timeout) !== settings?.timeoutMinutes[role];
  return <>
    <TextField fullWidth size="small" type="number" label={t(keys.modelConcurrency)} value={concurrency}
      inputProps={{ min: 1, max: MAX_AI_MODEL_CONCURRENCY, step: 1, 'aria-label': `${label} · ${t(keys.modelConcurrency)}` }}
      disabled={disabled} error={Boolean(settings && !validConcurrency)} onChange={(event) => model.editLimit(role, 'concurrency', event.target.value)} />
    <TextField fullWidth size="small" type="number" label={t(keys.requestTimeoutMinutes)} value={timeout}
      inputProps={{ min: 1, max: AI_MODEL_MAX_TIMEOUT_MINUTES, step: 1, 'aria-label': `${label} · ${t(keys.requestTimeoutMinutes)}` }}
      disabled={disabled} error={Boolean(settings && !validTimeout)} onChange={(event) => model.editLimit(role, 'timeoutMinutes', event.target.value)} />
    <Button type="submit" disabled={disabled || !validConcurrency || !validTimeout || !changed}>
      {t(keys.save)}
    </Button>
  </>;
}

export function DefaultModelSelects({ servers, model }: { servers: AiServer[]; model: DefaultModelsModel }) {
  const { t } = usePdfitI18n();
  const settings = useSyncExternalStore(model.subscribe, () => model.defaults);
  const pending = useSyncExternalStore(model.subscribe, () => model.pending);
  const error = useSyncExternalStore(model.subscribe, () => model.error);
  return <Stack spacing={1.5} sx={{ mb: 2 }}>
    <Box sx={{ overflowX: 'auto', pt: 1, pb: 0.5 }}>
      <Stack spacing={1.75} sx={{ minWidth: 545 }}>
        {DEFAULT_AI_MODEL_ROLES.map((role) => {
          const options = servers.flatMap((server) => {
            const candidates = role === 'llm' || role === 'narration' ? server.llmCandidates : role === 'embedding' ? server.embeddingCandidates
              : server.mediaCandidates.filter((candidate) => candidate.role === role);
            return candidates.flatMap((candidate) => {
              if (!candidate.id) return [];
              const voice = 'voice' in candidate && candidate.voice ? ` · ${candidate.voice}` : '';
              return [{ name: `${server.name} · ${candidate.name}${voice}`, serverId: server.id, modelId: candidate.id }];
            });
          });
          const selected = choiceValue(settings?.[role] ?? null);
          const legacy = role === 'llm' && settings && !settings.llmExplicit;
          const value = legacy ? 'legacy' : options.some((option) => choiceValue(option) === selected) ? selected : '';
          const label = t(defaultModelLabels[role]);
          const disabled = pending || !settings;
          return <Box key={role} component="form" sx={{ display: 'grid', gridTemplateColumns: 'minmax(185px, 1fr) minmax(125px, 18%) minmax(125px, 18%) auto', gap: 1.5 }} onSubmit={(event) => {
              event.preventDefault();
              void model.saveLimits(role);
            }}>
              <TextField select fullWidth size="small" label={label} value={value} disabled={disabled}
                InputLabelProps={{ shrink: true }} SelectProps={{ displayEmpty: !!settings }}
                onChange={(event) => {
                const option = options.find((item) => choiceValue(item) === event.target.value);
                const choice = option ? { serverId: option.serverId, modelId: option.modelId } : null;
                void model.update({ role, choice });
              }}>
                {legacy && <MenuItem value="legacy" disabled>{t(keys.legacyDefault)}{options[0] ? ` · ${options[0].name}` : ''}</MenuItem>}
                <MenuItem value="">{t(role === 'narration' ? keys.narrationFallback : keys.noDefaultModel)}</MenuItem>
                {options.map((option) => <MenuItem key={choiceValue(option)} value={choiceValue(option)}>{option.name}</MenuItem>)}
              </TextField>
              <RoleLimits model={model} role={role} disabled={disabled} />
          </Box>;
        })}
      </Stack>
    </Box>
    {error && <DismissibleAlert severity="error">{t(keys.modelError)}</DismissibleAlert>}
  </Stack>;
}
