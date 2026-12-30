import { PopupDialog } from '../viewer-popup/Popup.js';
import { scheduleVisiblePoll } from '../../model/visiblePoll.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useId, useSyncExternalStore } from 'react';
import {
  Box, Button, Card, DialogActions, DialogContent, DialogContentText, DialogTitle,
  LinearProgress, Stack, Tab, Tabs, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { EDUCATION_SET_NAME_LIMIT } from '../../../common/protocol/study-comic/education.js';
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
  const id = useId();
  const { busy, error, loaded, sets, selected, draft, generating, generation, section, setNameForm, removing } = model;
  useEffect(() => { void model.load(); }, []);
  useEffect(() => {
    if (!generating) return;
    let active = true;
    let cancel: (() => void) | undefined;
    const check = async () => {
      await model.pollGeneration();
      if (active && model.generating && selected === model.selected && generation?.id === model.generation?.id) {
        cancel = scheduleVisiblePoll(check, 1500);
      }
    };
    cancel = scheduleVisiblePoll(check, 0);
    return () => { active = false; cancel?.(); };
  }, [generating, selected, generation?.id]);

  return <Stack spacing={2} data-testid="study-education-settings" sx={{ maxWidth: 1100 }}>
    {busy && <LinearProgress aria-label={t(k.loading)} />}
    {error && !setNameForm && removing !== 'set' &&
      <DismissibleAlert severity="error" action={<Button disabled={busy} onClick={model.load}>{t(k.retry)}</Button>}>{t(errors[error])}</DismissibleAlert>}
    {loaded && <>
      <ComicAiAddress />
      <Card variant="outlined">
        <Stack direction="row" alignItems="center" gap={1} sx={{ px: 1, borderBottom: 1, borderColor: 'divider' }}>
          {sets.length > 0 && <Tabs value={sets.some(set => set.id === selected) ? selected : false}
            onChange={(_event, value: string) => void model.select(value)} aria-label={t(k.sets)}
            variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={{ minWidth: 0 }}>
            {sets.map(set => <Tab key={set.id} value={set.id} disabled={busy}
              label={<Box component="span" sx={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>{set.name}</Box>}
              id={id + '-set-' + set.id} aria-controls={id + '-set-panel-' + set.id}
              sx={{ textTransform: 'none', maxWidth: { xs: 180, sm: 280 }, whiteSpace: 'nowrap' }} />)}
          </Tabs>}
          <Button startIcon={<AddIcon />} onClick={() => model.openSetName('add')} disabled={busy}
            sx={{ flexShrink: 0, my: 0.5 }}>{t(k.newSet)}</Button>
        </Stack>
        {!sets.length && <Typography role="status" variant="body2" color="text.secondary" sx={{ p: 2 }}>
          {t(comicKeys.noSets)}
        </Typography>}
        {sets.map(set => <Box key={set.id} role="tabpanel" hidden={selected !== set.id}
          id={id + '-set-panel-' + set.id} aria-labelledby={id + '-set-' + set.id}>
          {selected === set.id && draft && <Stack spacing={1.5} sx={{ p: 2 }}>
            <Stack direction="row" gap={0.5} alignItems="center">
              <Typography component="h2" variant="h6" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{draft.name}</Typography>
              <Button size="small" disabled={busy} onClick={() => model.openSetName('rename')}>{t('edit')}</Button>
              <Button size="small" color="error" aria-label={t(k.deleteSet)} disabled={busy || generating}
                onClick={() => model.confirmRemoval('set')}>{t('delete')}</Button>
            </Stack>
            <Tabs value={section} onChange={(_event, value: typeof section) => model.chooseSection(value)}
              aria-label={draft.name} sx={{ borderBottom: 1, borderColor: 'divider' }}>
              <Tab value="characters" label={t(k.characters)} id={id + '-characters'} aria-controls={id + '-characters-panel'} />
              <Tab value="episodes" label={t(k.episodesTab)} id={id + '-episodes'} aria-controls={id + '-episodes-panel'} />
            </Tabs>
            <Box role="tabpanel" hidden={section !== 'characters'} id={id + '-characters-panel'} aria-labelledby={id + '-characters'}>
              {section === 'characters' && <EducationSetEditor />}
            </Box>
            <Box role="tabpanel" hidden={section !== 'episodes'} id={id + '-episodes-panel'} aria-labelledby={id + '-episodes'}>
              {section === 'episodes' && <EpisodeLibrary />}
            </Box>
          </Stack>}
        </Box>)}
      </Card>
    </>}
    {setNameForm && <SetNameDialog />}
    {removing === 'set' && <PopupDialog open onClose={busy ? undefined : () => model.confirmRemoval(null)}
      aria-labelledby={id + '-delete-title'} aria-describedby={id + '-delete-description'}>
      <DialogTitle id={id + '-delete-title'}>{t(k.deleteSet)}</DialogTitle>
      <DialogContent>
        <DialogContentText id={id + '-delete-description'}>{t(k.confirmSetDelete)}</DialogContentText>
        {error && <DismissibleAlert severity="error">{t(errors[error])}</DismissibleAlert>}
      </DialogContent>
      <DialogActions>
        <Button autoFocus disabled={busy} onClick={() => model.confirmRemoval(null)}>{t('cancel')}</Button>
        <Button color="error" disabled={busy || generating} onClick={model.deleteConfirmed}>{t(k.deleteSet)}</Button>
      </DialogActions>
    </PopupDialog>}
  </Stack>;
}

function ComicAiAddress() {
  const { t } = usePdfitI18n();
  const id = useId();
  useSyncExternalStore(model.urlEdit.subscribe, model.urlEdit.getVersion, model.urlEdit.getVersion);
  const { busy } = model;
  return <Stack component="form" spacing={0.5} onSubmit={event => { event.preventDefault(); void model.saveComicAiUrl(); }}>
    <Stack direction="row" alignItems="center" gap={1}>
      <TextField type="url" size="small" fullWidth label={t(k.comicAiUrl)} value={model.comicAiUrl}
        onChange={event => model.setComicAiUrl(event.target.value)}
        inputProps={{
          maxLength: STUDY_COMICAI_URL_LIMIT, title: t(k.comicAiHelp),
          'aria-describedby': model.comicAiUrlValid ? undefined : id + '-url-error',
        }}
        disabled={busy} error={!model.comicAiUrlValid} />
      <Button type="submit" variant="outlined" aria-label={t(k.comicAiSave)}
        disabled={busy || !model.comicAiUrlChanged || !model.comicAiUrlValid}
        sx={{ flexShrink: 0 }}>{t('save')}</Button>
    </Stack>
    {!model.comicAiUrlValid && <DismissibleAlert id={id + '-url-error'} severity="error">
      {t(k.comicAiInvalid)}
    </DismissibleAlert>}
  </Stack>;
}

function SetNameDialog() {
  useSyncExternalStore(model.nameEdit.subscribe, model.nameEdit.getVersion, model.nameEdit.getVersion);
  const { t } = usePdfitI18n();
  const id = useId();
  const { busy, error, setNameForm } = model;
  if (!setNameForm) return null;
  return <PopupDialog fullWidth maxWidth="xs" open onClose={busy ? undefined : model.closeSetName} aria-labelledby={id}>
    <Box component="form" onSubmit={event => { event.preventDefault(); void model.saveSetName(); }}>
      <DialogTitle id={id}>{t(setNameForm.mode === 'add' ? k.newSet : k.renameSet)}</DialogTitle>
      <DialogContent>
        {error && <DismissibleAlert severity="error" sx={{ mb: 1 }}>{t(errors[error])}</DismissibleAlert>}
        <TextField autoFocus required fullWidth size="small" margin="dense" label={t(k.setName)}
          value={setNameForm.name} disabled={busy} inputProps={{ maxLength: EDUCATION_SET_NAME_LIMIT }}
          onChange={event => model.changeSetName(event.target.value)} />
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={model.closeSetName}>{t('cancel')}</Button>
        <Button type="submit" variant="contained" disabled={busy || !model.canSaveSetName}>{t('save')}</Button>
      </DialogActions>
    </Box>
  </PopupDialog>;
}
