import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import type { ComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k, studyComicErrorKeys } from './resource.js';

export function EducationSetPicker({ picker, disabled, select, setSummary, retry }: {
  picker: NonNullable<StudyComicModel['picker']>; disabled: boolean; select(id: string): void; setSummary(text: string): void; retry(): void;
}) {
  const { t } = usePdfitI18n();
  return <Stack spacing={1.5} sx={{ p: 2 }}>
    {picker.loading ? <Typography role="status">{t(k.loading)}</Typography>
      : picker.error ? <Alert severity="error">{t(studyComicErrorKeys[picker.error])}</Alert>
      : !picker.sets.length ? <Typography role="status">{t(k.noSets)}</Typography>
      : <TextField select fullWidth size="small" label={t(k.set)} value={picker.selected}
          disabled={disabled} onChange={e => select(e.target.value)}>
          {picker.sets.map(set => <MenuItem key={set.id} value={set.id}>{set.name}</MenuItem>)}
        </TextField>}
    {!!picker.sets.length && <TextField multiline minRows={3} maxRows={8} fullWidth size="small"
      label={t(k.bookSummary)} helperText={t(k.bookSummaryHelp)} value={picker.summary}
      disabled={disabled} onChange={e => setSummary(e.target.value)} />}
    {!picker.loading && !picker.sets.length && <Button sx={{ alignSelf: 'start' }} onClick={retry}>{t(k.retry)}</Button>}
  </Stack>;
}

export function ProductionReader({ story, image, onPage }: {
  story: ComicStoryboard; image(page: number): string; onPage?: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  return <Stack spacing={1} sx={{ py: 1 }}>
    {story.assembledPages?.map(({ page, width, height }) => <Box component="img" key={page}
      src={image(page)} alt={t(k.assembledPage, { title: story.title, page })} width={width} height={height}
      sx={{ display: 'block', mx: 'auto', maxWidth: '100%', width, height: 'auto' }} />)}
    <Box component="details" sx={{ mx: 1.5 }}>
      <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>{t(k.dialogue)}</Typography>
      {story.panels.map((panel, i) => <Box key={i} sx={{ mt: 1 }}>
        <Typography variant="subtitle2">{t(k.panel, { number: i + 1 })}</Typography>
        {panel.dialogue.map((line, j) => <Typography variant="body2" key={j} dir="auto">
          <b>{story.characters.find(c => c.id === line.speaker)?.name ?? t(k.narrator)}</b> {line.text}</Typography>)}
        <Typography variant="body2">{panel.lesson}</Typography>
        {onPage && <Button size="small" onClick={() => onPage(panel.page)}>{t(k.sourcePage, { page: panel.page })}</Button>}
      </Box>)}
    </Box>
  </Stack>;
}
