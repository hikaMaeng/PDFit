import { Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { comicFigureLabels, MAX_COMIC_PANELS, MIN_COMIC_PANELS, type ComicSection, type ComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k } from './resource.js';

export function StoryboardEditor({ model, storyboard, section }: {
  model: StudyComicModel; storyboard: ComicStoryboard; section: ComicSection;
}) {
  const { t } = usePdfitI18n();
  return <Stack spacing={2}>
    <TextField label={t(k.title)} value={storyboard.title} onChange={(e) => model.updateTitle(e.target.value)} fullWidth />
    {storyboard.panels.map((panel, index) => {
      const cast = storyboard.characters.filter(({ id }) => panel.cast.includes(id));
      return <Stack key={index} component="fieldset" spacing={1.25} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2, minWidth: 0 }}>
        <Typography component="legend" variant="subtitle2">{t(k.panel, { number: index + 1 })}</Typography>
        <TextField multiline minRows={2} value={panel.scene} label={t(k.scene)}
          onChange={(e) => model.updatePanel(index, { scene: e.target.value })} />
        <TextField multiline value={panel.lesson} label={t(k.lesson)}
          onChange={(e) => model.updatePanel(index, { lesson: e.target.value })} />
        <TextField multiline value={comicFigureLabels(panel).join('\n')} label={t(k.figureLabels)}
          onChange={(e) => model.updatePanel(index, { figureLabels: e.target.value.split('\n') })} />
        <TextField type="number" value={panel.page || ''} label={t(k.source)}
          inputProps={{ min: section.first, max: section.last, step: 1 }} onChange={(e) => model.updatePanel(index, { page: Number(e.target.value) })} />
        <Box role="group" aria-label={t(k.cast)}>
          {storyboard.characters.map(({ id, name }) => <FormControlLabel key={id} label={name} control={<Checkbox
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
          <Button disabled={panel.dialogue.length === 1} onClick={() => model.updatePanel(index, { dialogue: panel.dialogue.filter((_, idx) => idx !== lineIndex) })}>
            {t(k.removeLine)}
          </Button>
        </Stack>)}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          <Button disabled={panel.dialogue.length >= 4}
            onClick={() => model.updatePanel(index, { dialogue: [...panel.dialogue, { speaker: 'narrator', text: '' }] })}>{t(k.addLine)}</Button>
          <Button color="error" disabled={storyboard.panels.length <= MIN_COMIC_PANELS}
            onClick={() => model.updatePanels(storyboard.panels.filter((_, idx) => idx !== index))}>{t(k.removePanel)}</Button>
        </Box>
      </Stack>;
    })}
    <Button disabled={storyboard.panels.length >= MAX_COMIC_PANELS} onClick={() => model.updatePanels([
      ...storyboard.panels, { scene: '', lesson: '', page: section.first, cast: [], dialogue: [{ speaker: 'narrator', text: '' }] },
    ])}>{t(k.addPanel)}</Button>
  </Stack>;
}
