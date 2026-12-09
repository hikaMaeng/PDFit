import { useSyncExternalStore } from 'react';
import { Alert, Box, Button, IconButton, Stack, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate';
import { EDUCATION_REFERENCE_LIMIT } from '../../../common/protocol/study-comic/education.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { studyEducationModel as model } from './model.js';
import { educationKeys as k } from './resource.js';

export function EducationSetEditor() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { draft, activeCharacter, busy, selected, removing, generating } = model;
  if (!draft) return null;
  const { settings, references } = draft;
  return <Stack spacing={2}>
    <TextField required size="small" label={t(k.setName)} value={draft.name}
      disabled={busy} inputProps={{ maxLength: 120 }} onChange={event => model.editSet('name', event.target.value)} />
    <TextField required fullWidth multiline minRows={3} maxRows={10} size="small" label={t(k.background)}
      value={settings.background} disabled={busy} inputProps={{ maxLength: 8000 }}
      onChange={event => model.editSet('background', event.target.value)} />
    <Stack spacing={1}>
      <Typography component="h3" variant="subtitle1">{t(k.characters)}</Typography>
      <Typography variant="body2" color="text.secondary">{t(k.castMinimum)}</Typography>
      <Stack direction="row" gap={1} flexWrap="wrap">
        {settings.characters.map(person => <Button variant={person.id === model.character ? 'contained' : 'outlined'}
          key={person.id} aria-pressed={person.id === model.character}
          onClick={() => model.chooseCharacter(person.id)} disabled={busy}>
          {person.name || t(k.unnamedCharacter)}
        </Button>)}
        <Button onClick={() => model.addCharacter()} disabled={busy}>{t(k.add)}</Button>
      </Stack>
      {activeCharacter && <Stack spacing={1.5} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
        {(['name', 'persona', 'appearance'] as const).map(field => <TextField key={field} required fullWidth size="small"
          label={t(k[field])} value={activeCharacter[field]} disabled={busy} multiline={field !== 'name'}
          inputProps={{ maxLength: field === 'name' ? 120 : 1600 }}
          onChange={event => model.editCharacter(field, event.target.value)} />)}
        <Stack direction="row" gap={1} flexWrap="wrap">
          {references.map(({ profileId, image }, index) => profileId === activeCharacter.id &&
            <Box key={index} sx={{ position: 'relative', width: 88, height: 88 }}>
              <Box component="img" src={image.startsWith('iVBOR') ? 'data:image/png;base64,' + image
                : image.startsWith('UklGR') ? 'data:image/webp;base64,' + image : 'data:image/jpeg;base64,' + image}
                width={88} height={88} alt={t(k.photo, { number: index + 1 })} sx={{ objectFit: 'contain' }} />
              <IconButton size="small" aria-label={t(k.removePhoto)} disabled={busy} onClick={() => model.removePhoto(index)}
                sx={{ position: 'absolute', top: 0, insetInlineEnd: 0, bgcolor: 'background.paper' }}><DeleteOutlineIcon fontSize="small" /></IconButton>
            </Box>)}
        </Stack>
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Button component="label" startIcon={<AddPhotoAlternateIcon />} disabled={busy || references.length >= EDUCATION_REFERENCE_LIMIT}>
            {t(k.addPhotos)}
            <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp" onChange={event => {
              const files = [...(event.target.files ?? [])]; event.target.value = '';
              if (files.length) void model.addPhotos(activeCharacter, files);
            }} />
          </Button>
          <Button color="error" disabled={busy || model.characterInUse(activeCharacter.id) || generating}
            onClick={() => model.removeCharacter(activeCharacter.id)}>{t(k.delete)}</Button>
        </Stack>
        {model.characterInUse(activeCharacter.id) && <Typography variant="caption">{t(k.characterInUse)}</Typography>}
      </Stack>}
    </Stack>
    {removing === 'set' && <Alert severity="warning">{t(k.confirmSetDelete)}</Alert>}
    <Stack direction="row" flexWrap="wrap" gap={1}>
      {removing === 'set' ? <>
        <Button disabled={busy} onClick={() => model.confirmRemoval(null)}>{t('cancel')}</Button>
        <Button color="error" disabled={busy || generating} onClick={model.deleteConfirmed}>{t(k.deleteSet)}</Button>
      </> : <>
        <Button variant="contained" disabled={busy || !model.canSaveSet || generating} onClick={model.saveSet}>{t(k.saveSet)}</Button>
        {selected && <Button color="error" disabled={busy || generating} onClick={() => model.confirmRemoval('set')}>{t(k.deleteSet)}</Button>}
      </>}
    </Stack>
  </Stack>;
}
