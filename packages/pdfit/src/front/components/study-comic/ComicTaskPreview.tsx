import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Box, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { STUDY_COMIC_PATH, STUDY_EDUCATION_LAYOUTS_PATH, parseComicLayoutPreview, type ComicAssembledPage, type ComicPanel, type ComicStoryboard, type ComicTask } from '../../../common/protocol/study-comic/index.js';
import { EPISODE_TEXT_FIELDS, type PreparedEpisode } from '../../../common/protocol/study-comic/education.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ComicPanelArt } from './ComicPanelArt.js';
import { ComicPlotFigure } from './ComicPlotFigure.js';
import { comicKeys as k } from './resource.js';
import { educationKeys as education } from '../study-education/resource.js';
import { ProductionDetails } from './ProductionReader.js';

type Scene = { action: string; page: number; dialogue: ComicPanel['dialogue'] };
type Result =
  | { stage: 'episode_match'; value: { episode: PreparedEpisode; reason: string } }
  | { stage: 'layout'; value: unknown }
  | { stage: 'review'; value: { panels: { panel: number; review: { observation: string } }[] } }
  | { stage: 'assemble'; value: { pages: ComicAssembledPage[] } }
  | { stage: 'summary'; value: { position: string; items: { text: string; page: number }[] } }
  | { stage: 'objectives'; value: { items: { goal: string; misconception: string; check: string; page: number }[] } }
  | { stage: 'scenario'; value: { scenes: Scene[] } }
  | { stage: 'visuals'; value: { items: { kind: 'diagram' | 'reference'; scene: number; brief: string; page: number }[] } }
  | { stage: 'storyboard'; value: ComicStoryboard }
  | { stage: 'lettering'; panel: ComicPanel; characters: ComicStoryboard['characters'] };

function ResultBody({ result, art }: { result: Result; art: string }) {
  const { t } = usePdfitI18n();
  const item = (index: number, page: number, content: ReactNode) => <Box key={index} sx={{ py: 1,
    '& + &': { borderTop: 1, borderColor: 'divider' } }}>
    {content}
    <Typography variant="caption" color="text.secondary">{t(k.source)} · {page}</Typography>
  </Box>;
  const lines = (dialogue: ComicPanel['dialogue'], cast: ComicStoryboard['characters'] = []) =>
    dialogue.map(({ speaker, text }, i) => <Typography key={i} variant="body2" dir="auto">
      <b>{speaker === 'narrator' ? t(k.narrator) : cast.find(c => c.id === speaker)?.name ?? speaker}</b> · {text}
    </Typography>);
  switch (result.stage) {
    case 'episode_match': return <Stack spacing={1}>
      <Typography variant="subtitle1">{result.value.episode.title}</Typography>
      <Box><Typography variant="subtitle2">{t(education.reason)}</Typography><Typography>{result.value.reason}</Typography></Box>
      {EPISODE_TEXT_FIELDS.map(field => result.value.episode[field] && <Box key={field}>
        <Typography variant="subtitle2">{t(education[field])}</Typography>
        <Typography>{result.value.episode[field]}</Typography>
      </Box>)}
      {!!result.value.episode.adaptationHooks?.length && <Box>
        <Typography variant="subtitle2">{t(education.hooks)}</Typography>
        <Box component="ul" sx={{ mt: 0 }}>
          {result.value.episode.adaptationHooks.map((hook, index) => <li key={index}>{hook}</li>)}
        </Box>
      </Box>}
    </Stack>;
    case 'layout': {
      const pages = parseComicLayoutPreview(result.value);
      if (!pages) return <DismissibleAlert severity="info">{t(k.resultUnavailable)}</DismissibleAlert>;
      return <Stack spacing={2}>{pages.map(({ page, layout, panels, panelNumbers }) => <Box key={page}>
        <Typography variant="subtitle1">
          {pages.length === 1 ? layout.label : t(k.assembledPage, { title: layout.label, page })}
        </Typography>
        {layout.id && <Box component="img" loading="lazy"
          src={STUDY_EDUCATION_LAYOUTS_PATH + '/' + encodeURIComponent(layout.id)}
          alt={t(k.assembledPage, { title: layout.label, page })} sx={{ maxWidth: '100%', maxHeight: 340, objectFit: 'contain' }} />}
        {panels.map(({ direction }, i) => <Typography key={panelNumbers[i]} variant="body2">
          <b>{t(k.panel, { number: panelNumbers[i] })}</b> {direction}</Typography>)}
      </Box>)}</Stack>;
    }
    case 'review': return <Stack spacing={1}>{result.value.panels.map(v => <Typography key={v.panel} variant="body2">
      <b>{t(k.panel, { number: v.panel })}</b> {v.review.observation}</Typography>)}</Stack>;
    case 'assemble': return <Stack>{result.value.pages.map(v => <Typography key={v.page}>
      {t(k.assembledPage, { title: t(k.assemble), page: v.page })} · {v.width} × {v.height}</Typography>)}</Stack>;
    case 'summary': return <><Typography>{result.value.position}</Typography>
      {result.value.items.map((v, i) => item(i, v.page, <Typography variant="body2">{v.text}</Typography>))}</>;
    case 'objectives': return <>{result.value.items.map((v, i) => item(i, v.page, <>
      <Typography variant="subtitle2">{v.goal}</Typography>
      <Typography variant="body2"><b>{t(k.misconception)}</b> · {v.misconception}</Typography>
      <Typography variant="body2"><b>{t(k.check)}</b> · {v.check}</Typography>
    </>))}</>;
    case 'scenario': return <>{result.value.scenes.map((v, i) => item(i, v.page, <>
      <Typography variant="subtitle2">{v.action}</Typography>{lines(v.dialogue)}
    </>))}</>;
    case 'visuals': return result.value.items.length ? <>{result.value.items.map((v, i) => item(i, v.page, <>
      <Typography variant="subtitle2">{t(k.sceneNumber)} {v.scene} · {t(k[v.kind])}</Typography>
      <Typography variant="body2">{v.brief}</Typography>
    </>))}</> : <Typography variant="body2">{t(k.noVisuals)}</Typography>;
    case 'storyboard': return <><Typography variant="subtitle1">{result.value.title}</Typography>
      {result.value.panels.map((v, i) => item(i, v.page, <>
        <Typography variant="subtitle2">{t(k.panel, { number: i + 1 })}</Typography>
        <Typography variant="body2">{v.scene}</Typography><Typography variant="body2">{v.lesson}</Typography>
        {lines(v.dialogue, result.value.characters)}
        {v.figureLabels?.map((label, j) => <Typography key={j} variant="body2">{label}</Typography>)}
        {v.plot && <ComicPlotFigure value={v.plot} page={v.page} />}
      </>))}</>;
    case 'lettering': return <ComicPanelArt src={art} eager panel={result.panel} cast={result.characters} />;
  }
}

export function ComicTaskPreview({ task, stage, onClose }: { task: ComicTask; stage: string; onClose: () => void }) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  const [result, setResult] = useState<Result | null>(null);
  const [failed, setFailed] = useState(false);
  const isImage = task.stage === 'image';
  const url = `${STUDY_COMIC_PATH}/tasks/${task.id}`;
  useEffect(() => {
    if (task.stage === 'image') return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`${url}/result`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: Result = await response.json();
        if (data.stage !== task.stage) throw new Error();
        if (!controller.signal.aborted) setResult(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [url, task.stage]);
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  return <PopupDialog open onClose={onClose} aria-labelledby={titleId} maxWidth={isImage ? 'md' : 'xs'} fullWidth
    PaperProps={{ ref: paperRef, sx: isImage ? (theme) => ({
      m: { xs: 1, sm: 2 },
      width: { xs: `calc(100% - ${theme.spacing(2)})`, sm: `calc(100% - ${theme.spacing(4)})` },
      height: { xs: `calc(100dvh - ${theme.spacing(2)})`, sm: `calc(100dvh - ${theme.spacing(4)})` },
      maxHeight: 'none',
      borderRadius: 2,
      display: 'grid',
      gridTemplateRows: 'auto minmax(min(8rem, 50dvh), 1fr)',
    }) : { maxHeight: 'min(72dvh, 560px)', borderRadius: 2 } }}>
    <DialogTitle {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, px: 2, py: 1, ...(isImage && { overflowWrap: 'anywhere' }) }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
        <Box id={titleId} component="span" sx={{ typography: 'subtitle1', fontWeight: 700 }}>{stage}</Box>
        <ViewerPopupCloseButton onClose={onClose} />
      </Stack>
      <Typography component="span" variant="caption" color="text.secondary">{task.bookTitle} · {task.section.title}</Typography>
      <ProductionDetails details={task.production} />
    </DialogTitle>
    <DialogContent dividers sx={{ px: 2, py: 1.5, overflowWrap: 'anywhere', whiteSpace: 'pre-line' }}
      onErrorCapture={() => setFailed(true)}>
      {failed ? <DismissibleAlert severity="info">{t(k.resultUnavailable)}</DismissibleAlert> : isImage
        ? <Box component="img" src={`${url}/art`} alt={stage}
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} />
        : result ? <ResultBody result={result} art={`${url}/art`} />
        : <Typography role="status" variant="body2">{t(k.loading)}</Typography>}
    </DialogContent>
  </PopupDialog>;
}
