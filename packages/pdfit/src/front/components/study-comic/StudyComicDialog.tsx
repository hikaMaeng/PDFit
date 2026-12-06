import { useId, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Stack, Typography } from '@mui/material';
import { parseComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { StoryboardEditor } from './StoryboardEditor.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k } from './resource.js';

const errorKeys = {
  outline: k.outline, ocr: k.ocr, length: k.length, config: k.config, busy: k.busy,
  changed: k.changed, script: k.script, image: k.image, failed: k.failed,
} as const;

export function StudyComicDialog({ model, onPage }: { model: StudyComicModel; onPage: (page: number) => void }) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  if (!model.open || !model.section) return null;
  const { section, status, error, processing, editor, confirmDelete } = model;
  const record = status?.record;
  const published = record?.published;
  const progress = status?.progress;
  const busy = processing || Boolean(progress);
  const valid = editor && parseComicStoryboard(editor, section, editor.characters);
  const dialogTitle = editor ? t(k.storyboard) : published?.title ?? t(k.open);

  return <Dialog open onClose={model.close} fullWidth maxWidth="sm" scroll="paper"
    aria-labelledby={titleId} onKeyDown={(event) => event.stopPropagation()} data-testid="study-comic-dialog">
    <DialogTitle id={titleId}>{dialogTitle}
      <Typography component="span" display="block" variant="body2" color="text.secondary">
        {section.title} · {t(k.range, { first: section.first, last: section.last })}
      </Typography>
    </DialogTitle>
    {busy && <LinearProgress aria-label={t(k.loading)}
      variant={progress?.stage === 'images' ? 'determinate' : 'indeterminate'}
      value={progress?.stage === 'images' ? progress.done / progress.total * 100 : undefined} />}
    <DialogContent dividers sx={{ p: editor ? 2 : 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
      {progress && <Typography role="status" sx={{ px: 2, py: 1.25 }}>{progress.stage === 'script'
        ? t(k.writing) : t(k.drawing, { current: progress.done + 1, total: progress.total })}</Typography>}
      {!progress && processing && <Typography role="status" sx={{ px: 2, py: 1.25 }}>{t(k.loading)}</Typography>}
      {error && <Alert severity="error" sx={{ m: 1 }}>{t(errorKeys[error])}</Alert>}
      {status?.stale && <Alert severity="warning" sx={{ m: 1 }}>{t(k.changed)}</Alert>}
      {confirmDelete && <Alert severity="warning" sx={{ m: 1 }}>{t(k.confirmDelete)}</Alert>}
      {editor ? <StoryboardEditor model={model} storyboard={editor} section={section} /> : record && published ? (
        <Stack component="ol" spacing={0} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {published.panels.map((panel, index) => <Box component="li" key={index} sx={{
            bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider',
          }}>
            <Box component="img" src={model.image(index, record.revision)} alt={panel.scene}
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
              {!status?.stale && <Button size="small" sx={{ alignSelf: 'flex-start' }} disabled={busy}
                onClick={() => { model.close(); onPage(panel.page); }}>{t(k.sourcePage, { page: panel.page })}</Button>}
            </Stack>
          </Box>)}
        </Stack>
      ) : !busy && record && !error && <Typography sx={{ px: 2, py: 1.5 }}>{t(k.draftOnly)}</Typography>}
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
      {confirmDelete ? <>
        <Button onClick={() => model.askDelete(false)} disabled={busy}>{t('cancel')}</Button>
        <Button color="error" onClick={model.remove} disabled={busy}>{t(k.delete)}</Button>
      </> : editor ? <>
        <Button onClick={model.closeEditor} disabled={busy}>{t(k.back)}</Button>
        <Button disabled={busy || !valid} onClick={() => void model.run('save')}>{t('save')}</Button>
        <Button variant="contained" disabled={busy || !valid} onClick={() => void model.run('render')}>{t(k.render)}</Button>
      </> : <>
        <Button onClick={model.close}>{t('close')}</Button>
        {record && <Button onClick={model.edit} disabled={busy}>{t(k.storyboard)}</Button>}
        {record && <Button color="error" onClick={() => model.askDelete(true)} disabled={busy}>{t(k.delete)}</Button>}
        {record && <Button onClick={() => void model.run('rewrite')} disabled={busy}>{t(k.rewrite)}</Button>}
        {!busy && error && !record && <Button variant="contained" onClick={() => void model.run('initial')}>{t(k.retry)}</Button>}
      </>}
    </DialogActions>
  </Dialog>;
}
