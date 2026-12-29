import { useSyncExternalStore } from 'react';
import { Box, Button, IconButton, Stack, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { studyEducationModel as model } from './model.js';
import { educationKeys as k } from './resource.js';

export function EducationSetEditor() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.characterEdit.subscribe, model.characterEdit.getVersion, model.characterEdit.getVersion);
  const { draft, activeCharacter, busy, generating } = model;
  if (!draft) return null;
  const { settings, references } = draft;
  const photos = references.map((photo, index) => ({ ...photo, index })).filter(photo => photo.profileId === activeCharacter?.id);
  return <Stack spacing={2}>
    <TextField required fullWidth multiline minRows={3} maxRows={10} size="small" label={t(k.background)}
      value={settings.background} disabled={busy} inputProps={{ maxLength: 8000 }}
      onChange={event => model.editBackground(event.target.value)} />
    <Stack spacing={1}>
      <Typography variant="body2" color="text.secondary">{t(k.castMinimum)}</Typography>
      <Stack role="group" aria-label={t(k.characters)} direction="row" gap={1} flexWrap="wrap">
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
          {photos.map(({ image, index }, position) =>
            <Box key={index} sx={{ position: 'relative', width: 88, height: 88 }}>
              <Box component="img" src={image.startsWith('iVBOR') ? 'data:image/png;base64,' + image
                : image.startsWith('UklGR') ? 'data:image/webp;base64,' + image : 'data:image/jpeg;base64,' + image}
                width={88} height={88} alt={t(k.photo, { number: position + 1 })} sx={{ objectFit: 'contain' }} />
              <IconButton size="small" aria-label={t(k.removePhoto)} disabled={busy} onClick={() => model.removePhoto(index)}
                sx={{ position: 'absolute', top: 0, insetInlineEnd: 0, bgcolor: 'background.paper' }}><DeleteOutlineIcon fontSize="small" /></IconButton>
            </Box>)}
        </Stack>
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Button component="label" startIcon={<AddPhotoAlternateIcon />} disabled={busy}>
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
    <Button variant="contained" sx={{ alignSelf: 'flex-start' }}
      disabled={busy || !model.canSaveSet || generating} onClick={model.saveSet}>{t(k.saveSet)}</Button>
  </Stack>;
}
