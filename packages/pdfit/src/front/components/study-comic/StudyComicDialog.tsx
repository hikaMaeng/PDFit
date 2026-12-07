import { useSyncExternalStore } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { parseComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { StoryboardEditor } from './StoryboardEditor.js';
import { PipelineEditor } from './PipelineEditor.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k, studyComicErrorKeys } from './resource.js';
import { StudyComicPopup } from './StudyComicPopup.js';

export function StudyComicDialog({ model, bookKey, onPage }: { model: StudyComicModel; bookKey: string; onPage: (page: number) => void }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  if (!model.open || !model.section) return null;
  const { section, status, error, processing, editor, confirmDelete } = model;
  const record = status?.record;
  const published = record?.published;
  const progress = status?.progress;
  const busy = processing || Boolean(progress);
  const valid = editor && parseComicStoryboard(editor, section, editor.characters);
  const dialogTitle = editor ? t(k.storyboard) : published?.title ?? t(k.open);
  const resumable = status?.job?.resumable;

  return <StudyComicPopup kind="study-comic" bookKey={bookKey} title={dialogTitle} onClose={model.close}
    subtitle={`${section.title} · ${t(k.range, { first: section.first, last: section.last })}`}>
    <Box sx={{ p: editor ? 2 : 0, flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
      {progress && <Typography role="status" sx={{ px: 2, py: 1.25 }}>{t(k.busy)}</Typography>}
      {!progress && processing && <Typography role="status" sx={{ px: 2, py: 1.25 }}>{t(k.loading)}</Typography>}
      {error && <Alert severity="error" sx={{ m: 1 }}>{t(studyComicErrorKeys[error])}</Alert>}
      {status?.stale && <Alert severity="warning" sx={{ m: 1 }}>{t(k.changed)}</Alert>}
      {confirmDelete && <Alert severity="warning" sx={{ m: 1 }}>{t(k.confirmDelete)}</Alert>}
      {model.stagesOpen ? <PipelineEditor model={model} disabled={busy} />
      : editor ? <StoryboardEditor model={model} storyboard={editor} section={section} /> : record && published ? (
        <Stack component="ol" spacing={0} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {published.panels.map((panel, index) => <Box component="li" key={index} sx={{
            bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider',
          }}>
            <Box component="img" src={model.image(index, record.imageRevision ?? record.revision)} alt={panel.scene}
              loading={index === 0 ? 'eager' : 'lazy'} width="1024" height="1024"
              sx={{ display: 'block', width: '100%', height: 'auto', aspectRatio: '1', objectFit: 'contain', bgcolor: 'action.hover' }} />
            <Stack spacing={0.75} sx={{ px: 2, pt: 1.5, pb: 2 }}>
              {panel.dialogue.map((line, lineIndex) => <Typography component="p" key={lineIndex} variant="body2">
                <Box component="span" sx={{ fontWeight: 700, marginInlineEnd: 1 }}>
                  {published.characters.find(({ id }) => id === line.speaker)?.name ?? t(k.narrator)}
                </Box>
                {line.text}
              </Typography>)}
              <Typography variant="body2" color="text.secondary">{panel.lesson}</Typography>
              {model.sourceVerified && !status?.stale && <Button size="small" sx={{ alignSelf: 'flex-start' }} disabled={busy}
                onClick={() => { model.close(); onPage(panel.page); }}>{t(k.sourcePage, { page: panel.page })}</Button>}
            </Stack>
          </Box>)}
        </Stack>
      ) : !busy && record && !error && <Typography sx={{ px: 2, py: 1.5 }}>{t(k.draftOnly)}</Typography>}
    </Box>
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, p: 1, paddingInlineEnd: 3, justifyContent: 'flex-end',
      borderTop: 1, borderColor: 'divider' }}>
      {confirmDelete ? <>
        <Button onClick={() => model.askDelete(false)} disabled={busy}>{t('cancel')}</Button>
        <Button color="error" onClick={model.remove} disabled={busy}>{t(k.delete)}</Button>
      </> : model.stagesOpen ? <>
        <Button onClick={model.toggleStages}>{t(k.back)}</Button>
        {resumable && !model.stageEditor && <Button disabled={busy} onClick={() => void model.run('resume')}>{t(k.resume)}</Button>}
      </> : editor ? <>
        <Button onClick={model.closeEditor} disabled={busy}>{t(k.back)}</Button>
        <Button disabled={busy || !valid} onClick={() => void model.run('save')}>{t('save')}</Button>
        <Button variant="contained" disabled={busy || !valid} onClick={() => void model.run('render')}>{t(k.render)}</Button>
      </> : <>
        {status?.job && <Button onClick={model.toggleStages} disabled={processing}>{t(k.stages)}</Button>}
        {resumable && <Button variant="contained" disabled={busy}
          onClick={() => void model.run('resume')}>{t(k.resume)}</Button>}
        {record && <Button onClick={model.edit} disabled={busy}>{t(k.storyboard)}</Button>}
        {record && <Button color="error" onClick={() => model.askDelete(true)} disabled={busy}>{t(k.delete)}</Button>}
        {record && <Button onClick={() => void model.run('rewrite')} disabled={busy}>{t(k.rewrite)}</Button>}
        {!busy && !record && !resumable && (error || status?.job?.phase === 'cancelled') &&
          <Button variant="contained" onClick={() => void model.run('initial')}>{t(k.retry)}</Button>}
      </>}
    </Stack>
  </StudyComicPopup>;
}
