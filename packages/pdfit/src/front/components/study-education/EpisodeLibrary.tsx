import { useSyncExternalStore } from 'react';
import {
  Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, FormGroup, List, ListItemButton, ListItemText, Stack, TextField, Typography,
} from '@mui/material';
import { EPISODE_TEXT_FIELDS, type EpisodeGeneration } from '../../../common/protocol/study-comic/education.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { comicKeys as comic } from '../study-comic/resource.js';
import { studyEducationModel as model } from './model.js';
import { educationKeys as k } from './resource.js';

const generationStatus = {
  queued: comic.queueWaiting, running: comic.queueRunning, succeeded: comic.queueDone,
  failed: k.generationFailed, cancelled: comic.queueCancelled,
} satisfies Record<EpisodeGeneration['status'], string>;

export function EpisodeLibrary() {
  const { t, language } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { busy, generating, generation, episodes, episode, readyForEpisodes } = model;
  return <>
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">{t(k.episodesHelp)}</Typography>
      {!readyForEpisodes && <Alert severity="info">{t(k.episodesNeedCharacters)}</Alert>}
      {!model.savedComicAiUrl && <Alert severity="info">{t(comic.comicai)}</Alert>}
      <Stack component="form" direction="row" alignItems="center" flexWrap="wrap" gap={1}
        onSubmit={event => { event.preventDefault(); void model.generate(language); }}>
        <TextField size="small" type="number" label={t(k.generateCount)} value={model.generationCount}
          inputProps={{ min: 1, step: 1 }} disabled={busy || generating || !readyForEpisodes} sx={{ width: 155 }}
          onChange={event => model.setGenerationCount(event.target.value)} />
        <Button type="submit" variant="contained"
          disabled={busy || generating || !readyForEpisodes || !model.countIsValid || !model.savedComicAiUrl}>{t(k.generate)}</Button>
        <Button onClick={() => model.openEpisode()} disabled={busy || !readyForEpisodes}>{t(k.addEpisode)}</Button>
      </Stack>
      {generation && <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
        <Typography role="status" variant="body2">{t(generationStatus[generation.status])}
          {generation.count !== undefined && ' · ' + t(k.episodeCount, { count: generation.count })}</Typography>
        {generating && <Button disabled={busy} onClick={() => model.changeGeneration('cancel')}>{t('cancel')}</Button>}
        {(generation.status === 'failed' || generation.status === 'cancelled') &&
          <Button disabled={busy} onClick={() => model.changeGeneration('retry')}>{t(k.retry)}</Button>}
      </Stack>}
      {episodes.length > 0 ? <List dense aria-label={t(k.episodes)} disablePadding>
        {episodes.map(saved => <ListItemButton key={saved.id} disabled={busy} onClick={() => model.openEpisode(saved)}>
          <ListItemText primary={<Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }}>
            <span>{saved.title}</span>
            {saved.outline && <Typography component="span" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {t(k.dramaOutline)} · <bdi>{saved.outline.id}</bdi>
            </Typography>}
          </Box>} secondary={saved.premise} secondaryTypographyProps={{ noWrap: true }} />
        </ListItemButton>)}
      </List> : readyForEpisodes && <Typography variant="body2" role="status">{t(k.noEpisodes)}</Typography>}
    </Stack>
    {episode && <EpisodeEditor />}
  </>;
}

function EpisodeEditor() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { savedCharacters, busy, removing, episode } = model;
  if (!episode) return null;
  const { outline } = episode.draft;
  return <Dialog fullWidth maxWidth="sm" open onClose={busy ? undefined : model.closeEpisode} aria-labelledby="study-episode-heading">
    <DialogTitle id="study-episode-heading">{t(episode.id ? k.editEpisode : k.addEpisode)}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2}>
        {model.error && <Alert severity="error">{t(model.error === 'invalid' ? k.invalid : k.error)}</Alert>}
        <TextField required size="small" label={t(k.episodeTitle)} value={episode.draft.title} disabled={busy}
          inputProps={{ maxLength: 120 }} onChange={event => model.editEpisode('title', event.target.value)} />
        {outline ? <Box component="details" sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
          <Typography component="summary" variant="body2" sx={{ cursor: 'pointer', overflowWrap: 'anywhere' }}>
            {t(k.dramaOutline)} · <bdi>{outline.id}</bdi>
          </Typography>
          <Stack component="dl" spacing={1} sx={{ m: 0, mt: 1 }}>
            <Box>
              <Typography component="dt" variant="caption" color="text.secondary">{t(k.premise)}</Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>{outline.setup}</Typography>
            </Box>
            <Box>
              <Typography component="dt" variant="caption" color="text.secondary">{t(k.turningPoint)}</Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>{outline.turn}</Typography>
            </Box>
            <Box>
              <Typography component="dt" variant="caption" color="text.secondary">{t(k.resolution)}</Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>{outline.payoff}</Typography>
            </Box>
          </Stack>
        </Box> : episode.id && <Typography variant="body2" color="text.secondary">{t(k.noDramaOutline)}</Typography>}
        <Box component="fieldset" sx={{ m: 0, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Typography component="legend" variant="body2">{t(k.episodeCast)} · {t(k.castMinimum)}</Typography>
          <FormGroup row>{savedCharacters.map(person => <FormControlLabel key={person.id} label={person.name}
            control={<Checkbox checked={episode.draft.characterIds.includes(person.id)} disabled={busy}
              onChange={() => model.toggleCast(person.id)} />} />)}</FormGroup>
        </Box>
        {EPISODE_TEXT_FIELDS.map(field => <TextField key={field} required fullWidth multiline minRows={2} maxRows={6}
          label={t(k[field])} value={episode.draft[field]} inputProps={{ maxLength: 2000 }} disabled={busy}
          onChange={event => model.editEpisode(field, event.target.value)} />)}
        <TextField required multiline minRows={2} maxRows={8} label={t(k.hooks)} helperText={t(k.hooksHelp)}
          value={episode.hooks} disabled={busy} onChange={event => model.editEpisode('hooks', event.target.value)} />
        {removing === 'episode' && <Alert severity="warning">{t(k.confirmEpisodeDelete)}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions>
      {removing === 'episode' ? <>
        <Button disabled={busy} onClick={() => model.confirmRemoval(null)}>{t('cancel')}</Button>
        <Button color="error" disabled={busy} onClick={model.deleteConfirmed}>{t(k.deleteEpisode)}</Button>
      </> : <>
        <Button disabled={busy} onClick={model.closeEpisode}>{t('cancel')}</Button>
        {episode.id && <Button color="error" disabled={busy} onClick={() => model.confirmRemoval('episode')}>{t(k.deleteEpisode)}</Button>}
        <Button variant="contained" disabled={busy || !model.canSaveEpisode} onClick={model.saveEpisode}>{t('save')}</Button>
      </>}
    </DialogActions>
  </Dialog>;
}
