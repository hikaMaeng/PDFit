import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Card, CardContent, IconButton, LinearProgress, List, ListItemButton, ListItemText, Stack, TextField, Typography } from '@mui/material';
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import { STUDY_EDUCATION_BACKGROUND_LIMIT, STUDY_COMICAI_URL_LIMIT } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { studyEducationModel as model } from './model.js';
import { educationKeys as k } from './resource.js';

export function StudyEducationSettings() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  useEffect(() => { void model.load(); }, []);
  const { settings, busy, error, selected, draft, active, background, removing } = model;
  return <Stack spacing={2} data-testid="study-education-settings" sx={{ maxWidth: 1100 }}>
    {busy && <LinearProgress aria-label={t(k.loading)} />}
    {error && <Alert severity="error" action={!settings && <Button onClick={model.load}>{t(k.retry)}</Button>}>
      {t(error === 'photo' ? k.photoError : k.error)}
    </Alert>}
    {settings && <>
      <Card variant="outlined"><CardContent>
        <Stack component="form" spacing={1.5} onSubmit={(event) => { event.preventDefault(); void model.saveComicAiUrl(); }}>
          <TextField type="url" fullWidth label={t(k.comicAiUrl)} value={model.comicAiUrl}
            onChange={(event) => model.setComicAiUrl(event.target.value)}
            inputProps={{ maxLength: STUDY_COMICAI_URL_LIMIT }} disabled={busy} error={!model.comicAiUrlValid}
            helperText={t(model.comicAiUrlValid ? k.comicAiHelp : k.comicAiInvalid)} />
          <Button type="submit" disabled={busy || !model.comicAiUrlChanged || !model.comicAiUrlValid}
            sx={{ alignSelf: 'flex-start' }}>{t(k.comicAiSave)}</Button>
        </Stack>
      </CardContent></Card>
      <Card variant="outlined"><CardContent>
        <Stack spacing={1.5}>
          <TextField label={t(k.background)} value={background} onChange={(event) => model.setBackground(event.target.value)}
            inputProps={{ maxLength: STUDY_EDUCATION_BACKGROUND_LIMIT }} minRows={3} maxRows={10} multiline fullWidth disabled={busy} />
          <Button onClick={model.saveBackground} disabled={busy || background.trim() === settings.background}
            sx={{ alignSelf: 'flex-start' }}>{t(k.saveBackground)}</Button>
        </Stack>
      </CardContent></Card>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(185px, 1fr) minmax(0, 3fr)' }, gap: 2 }}>
        <Card variant="outlined"><CardContent>
          <Typography variant="h6" component="h2">{t(k.characters)}</Typography>
          <List dense aria-label={t(k.characters)} data-testid="study-character-list" sx={{ maxHeight: 480, overflow: 'auto' }}>
            {settings.characters.map(({ id, name, importance }) => <ListItemButton key={id} selected={selected === id}
              onClick={() => model.select(id)} disabled={busy} data-testid="study-character-row">
              <ListItemText primary={name} secondary={String(importance)} />
            </ListItemButton>)}
          </List>
          <Button onClick={() => model.select(null)} disabled={busy}>{t(k.add)}</Button>
        </CardContent></Card>
        <Card variant="outlined"><CardContent>
          <Stack component="form" spacing={1.5} onSubmit={(event) => { event.preventDefault(); void model.save(); }}>
            <TextField label={t(k.name)} value={draft.name} onChange={(event) => model.update('name', event.target.value)}
              required inputProps={{ maxLength: 120 }} disabled={busy} />
            <TextField label={t(k.importance)} type="number" value={draft.importance} onChange={(event) => model.update('importance', event.target.value)}
              required inputProps={{ step: 1 }} helperText={t(k.importanceHelp)} disabled={busy} />
            <TextField label={t(k.persona)} value={draft.persona} onChange={(event) => model.update('persona', event.target.value)}
              required inputProps={{ maxLength: 2400 }} minRows={3} maxRows={10} multiline disabled={busy} />
            <TextField label={t(k.appearance)} value={draft.appearance} onChange={(event) => model.update('appearance', event.target.value)}
              inputProps={{ maxLength: 1200 }} minRows={2} maxRows={6} multiline disabled={busy} />
            {active && <>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {active.photos.map((id, index) => <Box key={id} sx={{ position: 'relative' }}>
                  <Box component="img" src={model.photo(active.id, id)} alt={t(k.photo, { number: index + 1 })} loading="lazy"
                    width={88} height={88} sx={{ borderRadius: 1, display: 'block', objectFit: 'cover' }} />
                  <IconButton type="button" size="small" aria-label={t(k.removePhoto, { number: index + 1 })} disabled={busy}
                    onClick={() => void model.removePhoto(id)} sx={{ position: 'absolute', insetInlineEnd: 0, top: 0, bgcolor: 'background.paper' }}>
                    <DeleteOutlineIcon fontSize="inherit" />
                  </IconButton>
                </Box>)}
              </Box>
              <Button component="label" tabIndex={0} disabled={busy} startIcon={<AddPhotoAlternateIcon />} sx={{ alignSelf: 'flex-start' }}>
                {t(k.addPhotos)}
                <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp" aria-label={t(k.addPhotos)} onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = '';
                  void model.addPhotos(files);
                }} />
              </Button>
              <Typography variant="caption" color="text.secondary">{t(k.photoNote)}</Typography>
            </>}
            {removing && <Alert severity="warning">{t(k.confirm)}</Alert>}
            <Stack direction="row" spacing={1} flexWrap="wrap">
              {removing ? <>
                <Button type="button" onClick={() => model.askRemove(false)} disabled={busy}>{t('cancel')}</Button>
                <Button type="button" color="error" onClick={model.remove} disabled={busy}>{t(k.delete)}</Button>
              </> : <>
                <Button variant="contained" type="submit" disabled={busy || !model.validDraft}>{t(k.save)}</Button>
                {active && <Button type="button" color="error" onClick={() => model.askRemove(true)} disabled={busy}>{t(k.delete)}</Button>}
              </>}
            </Stack>
          </Stack>
        </CardContent></Card>
      </Box>
    </>}
  </Stack>;
}
