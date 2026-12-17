import { DismissibleAlert } from '../DismissibleAlert.js';
import { Fragment } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import type { ComicProductionDetails, ComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { comicPagePlots } from '../../../common/protocol/study-comic/production.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k, studyComicErrorKeys } from './resource.js';
import { educationKeys as education } from '../study-education/resource.js';
import { ComicPlotFigure } from './ComicPlotFigure.js';

export function EducationSetPicker({ picker, disabled, select, setSummary, retry }: {
  picker: NonNullable<StudyComicModel['picker']>; disabled: boolean; select(id: string): void; setSummary(text: string): void; retry(): void;
}) {
  const { t } = usePdfitI18n();
  const ready = picker.sets.some(set => set.episodeCount > 0);
  return <Stack spacing={1.5} sx={{ p: 2 }}>
    {picker.loading ? <Typography role="status">{t(k.loading)}</Typography>
      : picker.error ? <DismissibleAlert severity="error">{t(studyComicErrorKeys[picker.error])}</DismissibleAlert>
      : !picker.sets.length ? <Typography role="status">{t(k.noSets)}</Typography>
      : <TextField select fullWidth size="small" label={t(k.set)} value={picker.selected}
          disabled={disabled} onChange={e => select(e.target.value)}>
          <MenuItem value="" disabled>{t(education.chooseSet)}</MenuItem>
          {picker.sets.map(set => <MenuItem key={set.id} value={set.id} disabled={!set.episodeCount}>
            {set.name} · {t(education.episodeCount, { count: set.episodeCount })}
          </MenuItem>)}
        </TextField>}
    {!picker.loading && !picker.error && !picker.comicAiConfigured && <Alert severity="info">{t(k.comicai)}</Alert>}
    {!picker.loading && !picker.error && picker.sets.length > 0 && !ready &&
      <Alert severity="info">{t(education.noEpisodes)}</Alert>}
    {ready && <TextField multiline minRows={3} maxRows={8} fullWidth size="small"
      label={t(k.bookSummary)} helperText={t(k.bookSummaryHelp)} value={picker.summary}
      disabled={disabled} onChange={e => setSummary(e.target.value)} />}
    {!picker.loading && <Stack direction="row" flexWrap="wrap" gap={1}>
      <Button component="a" href="/settings?tab=education" target="_blank" rel="noopener">{t(education.manage)}</Button>
      <Button onClick={retry} disabled={disabled}>{t(k.retry)}</Button>
    </Stack>}
  </Stack>;
}

export function ProductionDetails({ details }: { details?: ComicProductionDetails }) {
  const { t } = usePdfitI18n();
  if (!details?.setName && !details?.episodeTitle) return null;
  return <Stack spacing={0.25}>
    {details.setName && <Typography variant="caption" color="text.secondary">{t(k.set)} · {details.setName}</Typography>}
    {details.episodeTitle && <Typography variant="caption" color="text.secondary">{t(k.episodeMatch)} · {details.episodeTitle}</Typography>}
  </Stack>;
}

export function ProductionReader({ story, image, onPage }: {
  story: ComicStoryboard; image(page: number): string; onPage?: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  return <Stack spacing={1} sx={{ py: 1 }}>
    {story.production && <Box sx={{ mx: 1.5 }}><ProductionDetails details={story.production} /></Box>}
    {story.assembledPages?.map(assembled => {
      const { page, width, height, displayWidth } = assembled;
      return <Fragment key={page}>
        <Box sx={{ mx: 'auto', maxWidth: '100%', width: displayWidth ?? width, aspectRatio: `${width} / ${height}`, flexShrink: 0 }}>
          <Box component="img" src={image(page)} alt={t(k.assembledPage, { title: story.title, page })} width={width} height={height}
            loading={page === 1 ? 'eager' : 'lazy'} decoding="async"
            sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} />
        </Box>
        {comicPagePlots(assembled, story.panels).map(({ number, sourcePage, plot }) => <Box key={number}
          sx={{ mx: 'auto', maxWidth: '100%', width: displayWidth ?? width }}>
          <ComicPlotFigure value={plot} page={sourcePage} />
        </Box>)}
      </Fragment>;
    })}
    {story.production?.volumeReview && <PublicationEvidence story={story} onPage={onPage} />}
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

function PublicationEvidence({ story, onPage }: { story: ComicStoryboard; onPage?: (page: number) => void }) {
  const { t } = usePdfitI18n();
  const report = story.production?.volumeReview;
  if (!report) return null;
  const { pages, panels, graphics } = report;
  return <Box component="details" sx={{ mx: 1.5 }}>
    <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>
      {t(k.volumeReview, { pages, panels, graphics })}
    </Typography>
    {report.evidence.map(({ page, panel, quote }) => {
      const source = story.panels[panel - 1]?.page;
      return <Box key={panel} sx={{ my: 1 }}>
        <Typography variant="caption">{t(k.reviewEvidence, { page, panel })}</Typography>
        <Typography variant="body2" dir="auto">{quote}</Typography>
        {onPage && source && <Button size="small" onClick={() => onPage(source)}>{t(k.sourcePage, { page: source })}</Button>}
      </Box>;
    })}
  </Box>;
}
