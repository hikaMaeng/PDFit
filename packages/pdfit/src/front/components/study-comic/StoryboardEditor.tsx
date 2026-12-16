import { memo } from 'react';
import { Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { comicFigureLabels, MAX_COMIC_PANELS, type ComicPanel, type ComicSection, type ComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k } from './resource.js';
import { ComicPlotFigure } from './ComicPlotFigure.js';

// Panel objects are edited in place. Compare their fields, including the two
// mutable flags on a candidate, so edits to another panel skip this form.
const PanelEditor = memo(function PanelEditor({ model, index, characters, first, last, image, candidate,
  candidateReady, useCandidate, saving, ...panel }: ComicPanel & {
  model: StudyComicModel;
  index: number;
  characters: ComicStoryboard['characters'];
  first: number;
  last: number;
  image?: string | null;
  candidate?: StudyComicModel['editorPages'][number]['candidate'];
  candidateReady?: boolean;
  useCandidate?: boolean;
  saving: boolean;
}) {
  const { t } = usePdfitI18n();
  const cast = characters.filter(({ id }) => panel.cast.includes(id));
  const plot = panel.plot;
  return <Stack component="fieldset" spacing={1.25} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2, minWidth: 0 }}>
    <Typography component="legend" variant="subtitle2">{t(k.panel, { number: index + 1 })}</Typography>
    {candidate && <Stack spacing={0.5}>
      <Typography variant="subtitle2">{t(k.rejectedArt)}</Typography>
      <Box component="img" key={candidate.src} src={candidate.src} alt={t(k.imagePage, { page: index + 1 })}
        onLoad={() => model.candidateLoaded(index, candidate.attempt)}
        sx={{ display: 'block', maxWidth: '100%', maxHeight: 360, alignSelf: 'flex-start' }} />
      <Typography variant="body2" dir="auto">{candidate.observation}</Typography>
      <FormControlLabel label={t(k.useCandidate)} control={<Checkbox checked={useCandidate}
        disabled={!candidateReady || saving} onChange={(_, checked) => model.chooseCandidate(index, checked)} />} />
    </Stack>}
    {!candidate && image && <Box component="img" src={image} alt={t(k.imagePage, { page: index + 1 })}
      sx={{ display: 'block', maxWidth: '100%', maxHeight: 250, alignSelf: 'flex-start' }} />}
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5 }}>
      <Button component="label" tabIndex={0}>
        {t(image ? k.replacePage : k.uploadPage)}
        <Box component="input" type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) model.uploadPage(index, file);
          event.currentTarget.value = '';
        }} />
      </Button>
      {!candidate && image && panel.dialogue.length > 0 && <Button onClick={() => model.editPageBalloons(index + 1)}>
        {t(k.letteringPage, { page: index + 1 })}
      </Button>}
    </Stack>
    <TextField multiline minRows={2} value={panel.scene} label={t(k.scene)}
      onChange={(e) => model.updatePanel(index, { scene: e.target.value })} />
    <TextField multiline value={panel.lesson} label={t(k.lesson)}
      onChange={(e) => model.updatePanel(index, { lesson: e.target.value })} />
    <TextField multiline value={comicFigureLabels(panel).join('\n')} label={t(k.figureLabels)}
      onChange={(e) => model.updatePanel(index, { figureLabels: e.target.value.split('\n') })} />
    <TextField type="number" value={panel.page || ''} label={t(k.source)}
      inputProps={{ min: first, max: last, step: 1 }} onChange={(e) => model.updatePanel(index, { page: Number(e.target.value) })} />
    {plot !== undefined && <Box>
      <ComicPlotFigure value={plot} page={panel.page}/>
      {typeof plot?.caption === 'string' && <TextField fullWidth multiline label={t(k.plotCaption)} value={plot.caption}
        inputProps={{ maxLength: 240 }} onChange={(event) => model.updatePanel(index, { plot: { ...plot, caption: event.target.value } })} />}
      <Button size="small" onClick={() => model.updatePanel(index, { plot: undefined })}>{t(k.removePlot)}</Button>
    </Box>}
    <Box role="group" aria-label={t(k.cast)}>
      {characters.map(({ id, name }) => <FormControlLabel key={id} label={name} control={<Checkbox
        checked={panel.cast.includes(id)} disabled={panel.cast.length >= 5 && !panel.cast.includes(id)}
        onChange={(_, checked) => model.updatePanel(index, {
          cast: checked ? [...panel.cast, id] : panel.cast.filter((value) => value !== id),
          dialogue: checked ? panel.dialogue : panel.dialogue.map((item) => item.speaker === id ? { ...item, speaker: 'narrator' } : item),
        })} />} />)}
    </Box>
    {panel.dialogue.map((line, lineIndex) => <Stack key={lineIndex} spacing={1} direction={{ xs: 'column', sm: 'row' }}>
      <TextField select label={t(k.speaker)} value={line.speaker} sx={{ minWidth: 120 }}
        onChange={(e) => model.updatePanel(index, { dialogue: panel.dialogue.map((item, idx) => idx === lineIndex ? { ...item, speaker: e.target.value } : item) })}>
        <MenuItem value="narrator">{t(k.narrator)}</MenuItem>
        {cast.map(({ id, name }) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
      </TextField>
      <TextField fullWidth multiline label={t(k.dialogue)} value={line.text}
        onChange={(e) => model.updatePanel(index, { dialogue: panel.dialogue.map((item, idx) => idx === lineIndex ? { ...item, text: e.target.value } : item) })} />
      <Button onClick={() => model.updatePanel(index, { dialogue: panel.dialogue.filter((_, idx) => idx !== lineIndex) })}>
        {t(k.removeLine)}
      </Button>
    </Stack>)}
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Button disabled={panel.dialogue.length >= 4}
        onClick={() => model.updatePanel(index, { dialogue: [...panel.dialogue, { speaker: 'narrator', text: '' }] })}>{t(k.addLine)}</Button>
      <Button color="error" onClick={() => model.removePanel(index)}>{t(k.removePanel)}</Button>
    </Box>
  </Stack>;
});

export function StoryboardEditor({ model, storyboard, section }: {
  model: StudyComicModel; storyboard: ComicStoryboard; section: ComicSection;
}) {
  const { t } = usePdfitI18n();
  return <Stack spacing={2}>
    <TextField label={t(k.title)} value={storyboard.title} onChange={(e) => model.updateTitle(e.target.value)} fullWidth />
    {storyboard.panels.map((panel, index) => {
      const asset = model.editorPages[index];
      return <PanelEditor key={index} {...panel} model={model} index={index}
        characters={storyboard.characters} first={section.first} last={section.last} image={asset?.src}
        candidate={asset?.candidate} candidateReady={asset?.candidate?.loaded} useCandidate={asset?.candidate?.use}
        saving={model.editorSaving} />;
    })}
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Button disabled={storyboard.panels.length >= MAX_COMIC_PANELS} onClick={() => model.addPanel()}>{t(k.addPanel)}</Button>
      <Button component="label" tabIndex={0} disabled={storyboard.panels.length >= MAX_COMIC_PANELS}>
        {t(k.addImagePage)}
        <Box component="input" type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) model.addPanel(file);
          event.currentTarget.value = '';
        }} />
      </Button>
    </Box>
  </Stack>;
}
