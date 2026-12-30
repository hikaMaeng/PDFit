import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useSyncExternalStore } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { parseComicBalloonRects, parseComicStoryboard, type ComicPanel } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { StoryboardEditor } from './StoryboardEditor.js';
import { ComicPanelArt } from './ComicPanelArt.js';
import { studyComicQueue } from './queue.js';
import { PipelineEditor } from './PipelineEditor.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k, comicStageKeys, studyComicErrorKeys } from './resource.js';
import { EducationSetPicker, ProductionDetails, ProductionReader } from './ProductionReader.js';
import { StudyComicPopup } from './StudyComicPopup.js';
import { BalloonPlacementEditor } from './BalloonPlacementEditor.js';

function pairedBeats(panels: ComicPanel[]) {
  const paired = new Set<number>();
  for (let i = 0; i + 1 < panels.length; i++) {
    if (panels[i]!.frame === 'beat' && panels[i + 1]!.frame === 'beat') {
      paired.add(i);
      paired.add(++i);
    }
  }
  return paired;
}

export function StudyComicEntryNotice({ model }: { model: StudyComicModel }) {
  const { t } = usePdfitI18n();
  const notice = useSyncExternalStore(model.subscribe, () => model.entryNotice, () => model.entryNotice);
  return notice && <DismissibleAlert severity={notice === 'busy' ? 'info' : 'error'} sx={{ mx: 1, mb: 0.75 }}>
    {t(studyComicErrorKeys[notice])}
  </DismissibleAlert>;
}

export const StudyComicDialog = memo(function StudyComicDialog({ model, bookKey, onPage }: { model: StudyComicModel; bookKey: string; onPage: (page: number) => void }) {
  const { t } = usePdfitI18n();
  const snapshot = () => model.open ? model.getVersion() : null;
  useSyncExternalStore(model.subscribe, snapshot, snapshot);
  if (!model.open || !model.section) return null;
  const { section, status, error, processing, editor, confirmDelete, placement, editorLoading, editorSaving } = model;
  const record = status?.record;
  const published = record?.published;
  const assembled = Boolean(published?.assembledPages?.length);
  const paired = pairedBeats(published?.panels ?? []);
  const progress = status?.progress;
  const busy = processing || Boolean(progress);
  const dialogTitle = model.picker ? t(k.createWith) : placement ? t(k.letteringPage, { page: placement.page }) : editor ? t(k.storyboard) : published?.title ?? t(k.open);
  const openSource = model.sourceVerified && !status?.stale && !busy ? (page: number) => { model.close(); onPage(page); } : undefined;

  return <StudyComicPopup kind="study-comic" bookKey={bookKey} title={dialogTitle} onClose={model.close}
    subtitle={`${section.title} · ${t(k.range, { first: section.first, last: section.last })}`}>
    <Box data-popup-body="" sx={{ p: editor ? 2 : 0, flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain',
      containerType: 'size' }}>
      <ComicProgress model={model} />
      {(!progress && processing || editorLoading || editorSaving) && <Typography role="status" sx={{ px: 2, py: 1.25 }}>
        {model.waitingForSource ? t(k.waitingForSource) : model.readingSourcePage === null ? t(k.loading)
          : t(k.readingSourcePage, { page: model.readingSourcePage })}
      </Typography>}
      {error && <DismissibleAlert key={error} severity="error" sx={{ m: 1 }}>
        {t(studyComicErrorKeys[error])}
        {error === 'ocr' && model.missingSourcePages.length > 0 && <Stack spacing={0.25} alignItems="flex-start">
          <Typography variant="body2">{t(k.missingOcrPages, { pages: model.missingSourcePages.join(', ') })}</Typography>
          <Button size="small" onClick={() => {
            const first = model.missingSourcePages[0]!;
            model.close();
            onPage(first);
          }}>{t(k.sourcePage, { page: model.missingSourcePages[0]! })}</Button>
        </Stack>}
      </DismissibleAlert>}
      {status?.stale && <DismissibleAlert severity="warning" sx={{ m: 1 }}>{t(k.changed)}</DismissibleAlert>}
      {!model.picker && status?.stale === null && <DismissibleAlert severity="warning" sx={{ m: 1 }}>{t(k.sourceUnchecked)}</DismissibleAlert>}
      {confirmDelete && <Alert severity="warning" sx={{ m: 1 }}>{t(k.confirmDelete)}</Alert>}
      {model.picker || placement || model.stagesOpen || editor ? <ComicEditor model={model} busy={busy} />
      : record && published && assembled ? <ProductionReader story={published}
        image={page => model.assembledPage(page, record.imageRevision ?? record.revision)} onPage={openSource} />
      : record && published ? (
        <Box sx={{ containerType: 'inline-size', mx: 'auto', maxWidth: 'min(100%, 1520px)' }}>
        <Box component="ol" sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: '1fr',
          '@container (min-width: 560px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }}>
          {published.panels.map((panel, index) => <Box component="li" key={index} data-comic-frame={panel.frame} sx={{
            minWidth: 0, width: 'min(100%, clamp(440px, 100cqh, 760px))', justifySelf: 'center',
            boxSizing: 'border-box', gridColumn: paired.has(index) ? 'auto' : '1 / -1',
            bgcolor: 'background.paper', border: 1, borderColor: 'divider',
          }}>
            <ComicPanelArt panel={panel} cast={published.characters}
              src={model.image(index, record.imageRevision ?? record.revision)} eager={index === 0} />
            <Stack spacing={0.75} sx={{ px: 2, pt: 1.5, pb: 2 }}>
              {panel.frame ? <Box component="details">
                <Typography component="summary" variant="caption" sx={{ cursor: 'pointer' }}>{t(k.lesson)}</Typography>
                <Typography variant="body2">{panel.lesson}</Typography>
              </Box> : <Typography variant="body2" color="text.secondary">{panel.lesson}</Typography>}
              {model.sourceVerified && !status?.stale && <Button size="small" sx={{ alignSelf: 'flex-start' }} disabled={busy}
                onClick={() => { model.close(); onPage(panel.page); }}>{t(k.sourcePage, { page: panel.page })}</Button>}
            </Stack>
          </Box>)}
        </Box>
        </Box>
      ) : !busy && record && !error && <Typography sx={{ px: 2, py: 1.5 }}>{t(k.draftOnly)}</Typography>}
    </Box>
    <ComicActions model={model} busy={busy} />
  </StudyComicPopup>;
});

type ComicControlProps = { model: StudyComicModel; busy: boolean };

function ComicEditor({ model, busy }: ComicControlProps) {
  useSyncExternalStore(model.draftChanges.subscribe, model.draftChanges.getVersion, model.draftChanges.getVersion);
  const { section, editor, placement } = model;
  return model.picker ? <EducationSetPicker picker={model.picker} disabled={busy} select={value => model.selectSet(value)} setSummary={model.setBookSummary} retry={model.chooseEducationSet}/>
      : placement ? <BalloonPlacementEditor model={model} /> : model.stagesOpen ? <PipelineEditor model={model} disabled={busy} />
      : editor && section ? <StoryboardEditor model={model} storyboard={editor} section={section} /> : null;
}

function ComicProgress({ model }: { model: StudyComicModel }) {
  const { t } = usePdfitI18n();
  const production = () => model.status?.job?.production;
  useSyncExternalStore(model.progressChanges.subscribe, production, production);
  useSyncExternalStore(model.stageChanges.subscribe, model.stageChanges.getVersion, model.stageChanges.getVersion);
  const { status } = model;
  const published = status?.record?.published;
  const progress = status?.progress;
  const job = status?.job;
  const task = model.pipeline?.tasks.find(row => row.status === 'running') ?? model.pipeline?.tasks.find(row => row.status === 'queued');
  const progressLabel = task ? (task.stage === 'image' ? t(task.kind === 'production' ? k.panelImage : k.imagePage, { page: task.page })
    : task.stage === 'lettering' ? t(k.letteringPage, { page: task.page }) : t(comicStageKeys[task.stage])) : t(k.loading);
  return <>
      {progress && <Typography role="status" sx={{ px: 2, py: 1.25 }}>{progressLabel}</Typography>}
      {!model.picker && job?.production && (progress || model.stagesOpen || !published?.production) &&
        <Box sx={{ px: 2, py: 0.75 }}><ProductionDetails details={job.production} /></Box>}
  </>;
}

function ComicActions({ model, busy }: ComicControlProps) {
  const { t } = usePdfitI18n();
  const kind = () => model.pipeline?.kind;
  useSyncExternalStore(model.stageChanges.subscribe, kind, kind);
  useSyncExternalStore(model.draftChanges.subscribe, model.draftChanges.getVersion, model.draftChanges.getVersion);
  const { section, status, error, processing, editor, confirmDelete, placement, editorLoading, editorSaving } = model;
  if (!section) return null;
  const record = status?.record;
  const published = record?.published;
  const assembled = Boolean(published?.assembledPages?.length);
  const progress = status?.progress;
  const valid = editor && parseComicStoryboard(editor, section, editor.characters, true);
  const job = status?.job;
  const resumable = job?.resumable;
  return (
    <Stack component="footer" direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, p: 1, paddingInlineEnd: 3, justifyContent: 'flex-end',
      borderTop: 1, borderColor: 'divider' }}>
      {model.picker ? <>
        <Button onClick={model.closePicker} disabled={busy && !model.waitingForSource}>{t('cancel')}</Button>
        <Button variant="contained" disabled={busy || !model.canCreateProduction} onClick={model.createProduction}>{t(k.create)}</Button>
      </> : confirmDelete ? <>
        <Button onClick={() => model.askDelete(false)} disabled={busy}>{t('cancel')}</Button>
        <Button color="error" onClick={model.remove} disabled={busy}>{t(k.delete)}</Button>
      </> : placement ? <>
        <Button onClick={model.closePlacement} disabled={editorSaving}>{t('cancel')}</Button>
        <Button variant="contained" disabled={editorSaving || !parseComicBalloonRects(placement.balloons, placement.panel.dialogue.length)}
          onClick={() => void model.savePlacement()}>{t('save')}</Button>
      </> : model.stagesOpen ? <>
        {job && <Button onClick={() => { if (model.status?.job) studyComicQueue.review(model.status.job); }}>{t(k.queue)}</Button>}
        {model.pipeline?.kind !== 'production' && <Button onClick={() => void model.edit()} disabled={editorLoading}>{t(k.storyboard)}</Button>}
        <Button onClick={model.toggleStages}>{t(k.back)}</Button>
        {resumable && !model.stageEditor && <Button disabled={busy} onClick={() => void model.run('resume')}>{t(k.resume)}</Button>}
      </> : editor ? <>
        <Button onClick={model.closeEditor} disabled={editorSaving}>{t(k.back)}</Button>
        <Button disabled={editorSaving || !valid} onClick={() => void model.saveEditor()}>{t(progress ? k.saveAndStop : 'save')}</Button>
        <Button variant="contained" disabled={busy || editorSaving || !valid || !valid.panels.length}
          onClick={() => void model.saveEditor(true)}>{t(k.render)}</Button>
      </> : <>
        {status?.job && <Button onClick={model.toggleStages} disabled={processing}>{t(k.stages)}</Button>}
        {resumable && <Button variant="contained" disabled={busy}
          onClick={() => void model.run('resume')}>{t(k.resume)}</Button>}
        {!assembled && job?.kind !== 'production' && <Button onClick={() => void model.edit()} disabled={editorLoading}>{t(k.storyboard)}</Button>}
        {!assembled && record && job?.kind !== 'production' && <Button onClick={() => void model.run('render')} disabled={busy}>{t(k.redraw)}</Button>}
        {assembled && published && job?.kind === 'production' && job.phase === 'done' && record?.revision === record?.imageRevision && <>
          <TextField select size="small" label={t(k.redrawChoice)} value={model.redrawIndex}
            disabled={busy} onChange={e => model.selectRedraw(Number(e.target.value))} sx={{ minWidth: 122 }}>
            {published.panels.map((_, i) => <MenuItem key={i} value={i + 1}>{t(k.panel, { number: i + 1 })}</MenuItem>)}
          </TextField>
          <Button disabled={busy} onClick={model.redrawPanel}>{t(k.redrawPanel)}</Button>
        </>}
        {record && <Button color="error" onClick={() => model.askDelete(true)} disabled={busy}>{t(k.delete)}</Button>}
        {record && <Button onClick={model.chooseEducationSet} disabled={busy}>{t(k.createWith)}</Button>}
        {!busy && !record && (job?.kind === 'production' || !resumable) && (error || status?.job?.phase === 'cancelled') &&
          <Button variant="contained" onClick={model.chooseEducationSet}>{t(k.createWith)}</Button>}
      </>}
    </Stack>
  );
}
