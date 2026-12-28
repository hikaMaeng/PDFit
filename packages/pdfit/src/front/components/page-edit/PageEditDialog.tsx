import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useId, useRef, useSyncExternalStore, type ChangeEvent } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, MenuItem, Snackbar, Stack, TextField, Typography } from '@mui/material';
import { isPdfPageInsertion, PDF_PAGE_EDIT_STAGES, PDF_PAGE_IMAGE_TYPES } from '../../../common/protocol/pdf-page-edit/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { OnPageEditSaved, PageEditModel } from './model.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { RSC } from './resource.js';

const errors = {
  conflict: RSC.VIEWER_PAGE_EDIT_CONFLICT_ALERT,
  image: RSC.VIEWER_PAGE_EDIT_IMAGE_ALERT,
  'too-large': RSC.VIEWER_PAGE_EDIT_LIMIT_ALERT,
  unsupported: RSC.VIEWER_PAGE_EDIT_UNSUPPORTED_ALERT,
  busy: RSC.VIEWER_PAGE_EDIT_BUSY_ALERT,
  'chunk-pending': RSC.VIEWER_PAGE_EDIT_CHUNK_PENDING_ALERT,
  clipboard: RSC.VIEWER_PAGE_EDIT_CLIPBOARD_ALERT,
  'last-page': RSC.VIEWER_PAGE_EDIT_LAST_ALERT,
  failed: RSC.VIEWER_PAGE_EDIT_FAILED_ALERT,
  invalid: RSC.VIEWER_PAGE_EDIT_FAILED_ALERT,
  missing: RSC.VIEWER_PAGE_EDIT_FAILED_ALERT,
} as const;

const stageLabels = {
  sending: RSC.VIEWER_PAGE_EDIT_SENDING_STATUS,
  reading: RSC.VIEWER_PAGE_EDIT_READING_STATUS,
  editing: RSC.VIEWER_PAGE_EDIT_EDITING_STATUS,
  writing: RSC.VIEWER_PAGE_EDIT_WRITING_STATUS,
  updating: RSC.VIEWER_PAGE_EDIT_UPDATING_STATUS,
};
const actionLabels = {
  'insert-before': RSC.VIEWER_PAGE_EDIT_INSERT_LABEL,
  'insert-after': RSC.VIEWER_PAGE_EDIT_INSERT_LABEL,
  delete: RSC.VIEWER_PAGE_EDIT_DELETE_LABEL,
  replace: RSC.VIEWER_PAGE_EDIT_REPLACE_LABEL,
  right: RSC.VIEWER_PAGE_EDIT_RIGHT_LABEL,
  left: RSC.VIEWER_PAGE_EDIT_LEFT_LABEL,
};

function tick(listener: () => void) {
  const timer = window.setInterval(listener, 1000);
  return () => window.clearInterval(timer);
}

function Elapsed({ started }: { started: number }) {
  const { t } = usePdfitI18n();
  const seconds = useSyncExternalStore(tick, () => Math.floor((performance.now() - started) / 1000));
  return <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
    {t(RSC.VIEWER_PAGE_EDIT_ELAPSED_STATUS, { seconds })}
  </Typography>;
}

function ImagePreview({ image }: { image: File }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(image);
    if (ref.current) ref.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return <Box component="img" ref={ref} alt={image.name} sx={{ maxWidth: '100%', maxHeight: 180, objectFit: 'contain', alignSelf: 'start' }} />;
}

export function PageEditDialog({ model, onSaved }: { model: PageEditModel; onSaved: OnPageEditSaved }) {
  const { t } = usePdfitI18n();
  const id = useId();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { draft, saving, error, progress } = model;
  const open = !!draft || saving;
  const stage = progress && t(stageLabels[progress.stage]);
  const inserting = draft && isPdfPageInsertion(draft.operation);
  const replacing = draft?.operation === 'replace';
  const deleting = draft?.operation === 'delete';
  const message = error && t(errors[error] ?? errors.failed);
  const { paperRef, titleBarProps } = useViewerPopupOffset(open);

  return <>
    <Dialog open={open} onClose={() => model.close()} transitionDuration={0} fullWidth maxWidth="xs" aria-labelledby={id} PaperProps={{ ref: paperRef }}
      onPaste={(event) => {
        if (!inserting && !replacing) return;
        const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith('image/'));
        if (image) { event.preventDefault(); model.setImage(image); }
      }}>
      {progress && stage ? <>
        <DialogTitle {...titleBarProps} id={id} sx={viewerPopupTitleBarSx}>
          {t(RSC.VIEWER_PAGE_EDIT_PROGRESS_TEXT, { page: progress.page, action: t(actionLabels[progress.operation]) })}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} sx={{ pt: 1 }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
              <Typography variant="body2" role="status">
                {progress.stage === 'sending' ? stage : t(RSC.VIEWER_PAGE_EDIT_STEP_STATUS, {
                  current: PDF_PAGE_EDIT_STAGES.indexOf(progress.stage) + 1, total: PDF_PAGE_EDIT_STAGES.length, stage,
                })}
              </Typography>
              <Elapsed started={progress.started} />
            </Stack>
            <LinearProgress aria-label={stage} sx={{ height: 6, borderRadius: 1 }} />
          </Stack>
        </DialogContent>
      </> : draft && <form onSubmit={(event) => { event.preventDefault(); void model.save(draft, onSaved); }}>
        <DialogTitle {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <span id={id}>{t(inserting ? RSC.VIEWER_PAGE_EDIT_INSERT_TITLE
            : replacing ? RSC.VIEWER_PAGE_EDIT_REPLACE_TITLE : RSC.VIEWER_PAGE_EDIT_DELETE_TITLE, { page: draft.page })}</span>
          <ViewerPopupRefreshButton disabled={saving} onRefresh={() => model.refresh()} />
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {inserting && <TextField select label={t(RSC.VIEWER_PAGE_EDIT_POSITION_LABEL)} size="small"
              value={draft.operation} disabled={saving} onChange={(event) => model.setInsertion(event.target.value === 'insert-before' ? 'insert-before' : 'insert-after')}>
              <MenuItem value="insert-before">{t(RSC.VIEWER_PAGE_EDIT_BEFORE_LABEL)}</MenuItem>
              <MenuItem value="insert-after">{t(RSC.VIEWER_PAGE_EDIT_AFTER_LABEL)}</MenuItem>
            </TextField>}
            {(inserting || replacing) && <>
              <Stack direction="row" gap={1} flexWrap="wrap">
                <Button component="label" variant="outlined" disabled={saving}>
                  {t(RSC.VIEWER_PAGE_EDIT_FILE_LABEL)}
                  <Box component="input" type="file" aria-label={t(RSC.VIEWER_PAGE_EDIT_FILE_LABEL)}
                    accept={PDF_PAGE_IMAGE_TYPES.join(',')} disabled={saving}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) model.setImage(file);
                      event.currentTarget.value = '';
                    }}
                    sx={{ position: 'absolute', width: 1, height: 1, clipPath: 'inset(50%)', overflow: 'hidden', whiteSpace: 'nowrap' }} />
                </Button>
                <Button variant="outlined" disabled={saving} onClick={() => void model.readClipboard()}>{t(RSC.VIEWER_PAGE_EDIT_PASTE_BUTTON)}</Button>
              </Stack>
              <Typography variant="caption" color="text.secondary">{t(inserting ? RSC.VIEWER_PAGE_EDIT_BLANK_MESSAGE : RSC.VIEWER_PAGE_EDIT_IMAGE_MESSAGE)}</Typography>
              {draft.image && <>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{draft.image.name}</Typography>
                <ImagePreview image={draft.image} />
              </>}
            </>}
            <Typography variant="body2" color="text.secondary">{t(RSC.VIEWER_PAGE_EDIT_OVERWRITE_MESSAGE)}</Typography>
            {message && <DismissibleAlert severity="error">{message}</DismissibleAlert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button disabled={saving} onClick={() => model.close()}>{t('cancel')}</Button>
          <Button type="submit" variant="contained" color={deleting ? 'error' : 'primary'}
            disabled={saving || (replacing && !draft.image) || error === 'conflict'}>{t(saving ? 'saving' : deleting ? 'delete' : 'save')}</Button>
        </DialogActions>
      </form>}
    </Dialog>
    <Snackbar open={model.saved || (!draft && !!error)} onClose={model.clearNotice} autoHideDuration={error ? 7000 : 3000}>
      <Alert severity={error ? 'error' : 'success'} onClose={model.clearNotice}>{message ?? t(RSC.VIEWER_PAGE_EDIT_SAVED_STATUS)}</Alert>
    </Snackbar>
  </>;
}
