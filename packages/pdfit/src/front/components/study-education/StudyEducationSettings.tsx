import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Button, Card, CardContent, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { STUDY_COMICAI_URL_LIMIT } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { comicKeys } from '../study-comic/resource.js';
import { EducationSetEditor } from './EducationSetEditor.js';
import { EpisodeLibrary } from './EpisodeLibrary.js';
import { studyEducationModel as model } from './model.js';
import { educationKeys as k } from './resource.js';

const errors = {
  request: k.error, photo: k.photoError, invalid: k.invalid, comicai: comicKeys.comicai,
  missing: k.missing, busy: comicKeys.busy, comicaiConnection: comicKeys.comicaiConnection, educationLlm: comicKeys.educationLlm,
};

export function StudyEducationSettings() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  useEffect(() => { void model.load(); }, []);
  const { busy, error, loaded, sets, selected, draft } = model;
  return <Stack spacing={2} data-testid="study-education-settings" sx={{ maxWidth: 1100 }}>
    {busy && <LinearProgress aria-label={t(k.loading)} />}
    {error && <Alert severity="error" action={<Button disabled={busy} onClick={model.load}>{t(k.retry)}</Button>}>{t(errors[error])}</Alert>}
    {loaded && <Card variant="outlined"><CardContent>
      <Stack component="form" spacing={1.5} onSubmit={event => { event.preventDefault(); void model.saveComicAiUrl(); }}>
        <TextField type="url" fullWidth label={t(k.comicAiUrl)} value={model.comicAiUrl}
          onChange={event => model.setComicAiUrl(event.target.value)} inputProps={{ maxLength: STUDY_COMICAI_URL_LIMIT }}
          disabled={busy} error={!model.comicAiUrlValid} helperText={t(model.comicAiUrlValid ? k.comicAiHelp : k.comicAiInvalid)} />
        <Button type="submit" disabled={busy || !model.comicAiUrlChanged || !model.comicAiUrlValid}
          sx={{ alignSelf: 'flex-start' }}>{t(k.comicAiSave)}</Button>
      </Stack>
    </CardContent></Card>}
    {loaded && <Card variant="outlined"><CardContent>
      <Stack spacing={2}>
        <Typography component="h2" variant="h6">{t(k.sets)}</Typography>
        <Stack direction="row" flexWrap="wrap" gap={1} alignItems="center">
          {sets.length > 0 && <TextField select size="small" label={t(comicKeys.set)} value={selected}
            onChange={event => void model.select(event.target.value)} disabled={busy} sx={{ minWidth: 230 }}>
            <MenuItem value="" disabled>{t(k.chooseSet)}</MenuItem>
            {sets.map(set => <MenuItem key={set.id} value={set.id} data-set-id={set.id}>
              {set.name} · {t(k.episodeCount, { count: set.episodeCount })}
            </MenuItem>)}
          </TextField>}
          <Button onClick={model.newSet} disabled={busy}>{t(k.newSet)}</Button>
          <Button onClick={model.importLegacy} disabled={busy}>{t(k.importLegacy)}</Button>
        </Stack>
        {!sets.length && !draft && <Typography variant="body2" color="text.secondary">{t(comicKeys.noSets)}</Typography>}
        {draft && <EducationSetEditor />}
      </Stack>
    </CardContent></Card>}
    {!!selected && model.removing !== 'set' && <EpisodeLibrary />}
  </Stack>;
}
