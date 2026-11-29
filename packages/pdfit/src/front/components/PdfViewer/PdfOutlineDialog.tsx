import { memo, useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  Alert, AlertTitle, Box, Button, CircularProgress, IconButton, LinearProgress,
  List, ListItem, ListItemButton, ListItemText, Paper, TextField, Typography,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined';
import { BOOK_OUTLINE_MAX_DEPTH, BOOK_OUTLINE_MAX_ENTRIES, BOOK_OUTLINE_MAX_TITLE_LENGTH, type BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { useViewerPopupGeometry } from '../../hooks/useViewerPopupGeometry.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOutlineModel } from '../../viewer/outlineModel.js';
import type { OutlineReader, PdfOutlineStorage } from '../../viewer/storedOutline.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';
import { RSC } from './resource.js';

function defaultOutlineRect(bounds: { width: number }) {
  const width = 560;
  return { x: Math.max(0, Math.round((bounds.width - width) / 2)), y: 12, width, height: 660 };
}

type Props = {
  id: string;
  bookKey: string;
  open: boolean;
  readOutline: OutlineReader;
  storage?: PdfOutlineStorage | null;
  pageCount: number;
  /** 1-based page of the reader's current position, used to mark the current chapter. */
  currentPage: number;
  /** Moves the viewer to a 1-based page. */
  onSelectPage: (page: number) => void;
  onClose: () => void;
};

const PdfOutlineDialog = memo(function PdfOutlineDialog({ id, bookKey, open, readOutline, storage, pageCount, currentPage, onSelectPage, onClose }: Props) {
  const { t } = usePdfitI18n();
  const editorId = useId();
  const titleId = useId();
  const headingRef = useRef<HTMLDivElement>(null);
  const { popupRef, rect, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind: 'outline', bookKey, defaultRect: defaultOutlineRect, minWidth: 300, minHeight: 260, open,
  });
  const model = getOutlineModel(readOutline, storage);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { result, canSave, draft, error, mode, pending } = model;
  const chapterStarts = useMemo(() => {
    if (!open || result?.status !== 'ok' || mode !== 'view') return [];
    return result.entries.filter((entry): entry is BookOutlineEntry & { page: number } => entry.page !== null)
      .sort((left, right) => left.page - right.page);
  }, [mode, open, result]);
  const loading = pending === 'load' || !result;
  const changing = pending === 'change';
  const setPageLabel = canSave && currentPage >= 1 && currentPage <= pageCount
    ? t(RSC.VIEWER_OUTLINE_SET_CURRENT_PAGE_BUTTON, { page: currentPage })
    : null;
  const messages = {
    empty: 'tocFailedEmpty', read: 'tocFailedError',
    write: RSC.VIEWER_OUTLINE_WRITE_FAILED_ALERT, invalid: RSC.VIEWER_OUTLINE_INVALID_ALERT,
  } as const;

  useEffect(() => {
    if (open) {
      void model.load();
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [open, model]);

  const close = () => {
    if (changing) return;
    model.cancel();
    if (document.activeElement === document.body || popupRef.current?.contains(document.activeElement)) {
      document.getElementById(`${id}-trigger`)?.focus({ preventScroll: true });
    }
    onClose();
  };

  if (!open) return null;

  // Equal starts keep the original outline order, so the last one remains the current chapter.
  let firstAfterPage = 0;
  let end = chapterStarts.length;
  while (firstAfterPage < end) {
    const middle = Math.floor((firstAfterPage + end) / 2);
    if (chapterStarts[middle].page <= currentPage) firstAfterPage = middle + 1;
    else end = middle;
  }
  const currentKey = chapterStarts[firstAfterPage - 1]?.key ?? null;

  return <Paper ref={popupRef} id={id} role="dialog" aria-modal={false} aria-labelledby={titleId} data-testid="pdf-outline-dialog"
    elevation={16}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    }}
    sx={{
      boxSizing: 'border-box', position: 'absolute', zIndex: 26,
      left: rect.x, top: rect.y, width: rect.width, height: rect.height,
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
      border: 1, borderColor: 'divider', borderRadius: 2,
      bgcolor: 'background.paper', backgroundImage: 'none',
    }}
  >
    <Box component="header" ref={headingRef} {...viewerPopupTitleBarProps(moveHandleProps, t(RSC.VIEWER_OUTLINE_MOVE_LABEL))}
      dir="ltr" sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: 0.5, pl: 1,
        paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
      <Box dir="auto" sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 0.75, p: 0.5 }}>
        <DragIndicatorIcon fontSize="small" color="action" />
        <Typography id={titleId} component="h2" variant="subtitle2" fontWeight={700}>{t('tableOfContents')}</Typography>
      </Box>
      <ViewerPopupCloseButton onClose={close} disabled={changing} />
    </Box>
    {changing && <LinearProgress aria-label={t('tableOfContents')} />}
    {error && <Alert severity="error" sx={{ m: 2 }}>{t(messages[error])}</Alert>}
    <Box aria-busy={loading || changing} sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      {loading ? (
        <Box role="status" data-testid="pdf-outline-loading" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1.5, py: 5 }}>
          <CircularProgress size={22} />
          <Typography variant="body2" color="text.secondary">{t('tocLoading')}</Typography>
        </Box>
      ) : mode === 'delete' ? (
        <Alert severity="warning" sx={{ m: 2 }}>{t(RSC.VIEWER_OUTLINE_DELETE_MESSAGE)}</Alert>
      ) : mode === 'edit' ? (
        <Box component="form" id={editorId} sx={{ p: 2 }} onSubmit={(event) => {
          event.preventDefault();
          void model.save(new FormData(event.currentTarget), pageCount);
        }}>
          <Box component="fieldset" disabled={changing} sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
            {draft.map(({ id, entry }, index) => (
              <Box key={id} data-testid="pdf-outline-edit-row" sx={{
                display: 'grid', gridTemplateColumns: { xs: '1fr 1fr auto', sm: 'minmax(0, 1fr) 6rem 5rem auto' },
                alignItems: 'center', gap: 1, mb: 2, contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 84px',
              }}>
                <TextField name={`title-${id}`} label={t(RSC.VIEWER_OUTLINE_ENTRY_TITLE_LABEL)} size="small" required
                  defaultValue={entry?.title ?? ''} inputProps={{ maxLength: BOOK_OUTLINE_MAX_TITLE_LENGTH }}
                  InputLabelProps={{ shrink: true }}
                  sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' } }} />
                <TextField name={`page-${id}`} label={t(RSC.VIEWER_OUTLINE_ENTRY_PAGE_LABEL)} type="number" size="small"
                  defaultValue={entry ? (entry.page ?? '') : currentPage} inputProps={{ min: 1, max: pageCount, step: 1 }}
                  InputLabelProps={{ shrink: true }} />
                <TextField name={`level-${id}`} label={t(RSC.VIEWER_OUTLINE_ENTRY_LEVEL_LABEL)} type="number" size="small" required
                  defaultValue={(entry?.depth ?? 0) + 1} inputProps={{ min: 1, max: BOOK_OUTLINE_MAX_DEPTH, step: 1 }}
                  InputLabelProps={{ shrink: true }} />
                <IconButton type="button" aria-label={t(RSC.VIEWER_OUTLINE_REMOVE_ENTRY_BUTTON, { number: index + 1 })} onClick={() => model.removeRow(index)}>
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </Box>
            ))}
            <Button type="button" disabled={changing || draft.length >= BOOK_OUTLINE_MAX_ENTRIES} onClick={model.addRow}>{t(RSC.VIEWER_OUTLINE_ADD_ENTRY_BUTTON)}</Button>
          </Box>
        </Box>
      ) : result.status === 'deleted' ? (
        <Alert severity="info" role="status" data-testid="pdf-outline-deleted" sx={{ m: 2 }}>{t(RSC.VIEWER_OUTLINE_DELETED_MESSAGE)}</Alert>
      ) : result.status === 'failed' ? (
        <Box sx={{ p: 2 }}>
          <Alert
            severity="error"
            role="alert"
            data-testid="pdf-outline-failed"
            data-reason={result.reason}
            action={result.reason === 'error' ? <Button color="inherit" size="small" disabled={changing} onClick={model.load}>{t('tocRetry')}</Button> : undefined}
          >
            <AlertTitle>{t('tocLoadFailed')}</AlertTitle>
            {t(result.reason === 'empty' ? 'tocFailedEmpty' : 'tocFailedError')}
          </Alert>
        </Box>
      ) : (
        <List dense aria-label={t('tableOfContents')} data-testid="pdf-outline-list" data-source={result.source ?? ''} sx={{ py: 0.5 }}>
          {result.entries.map((entry) => {
            const current = entry.key === currentKey;
            const { page } = entry;
            return <ListItem key={entry.key} disablePadding sx={{ paddingInlineEnd: setPageLabel ? 1 : 0, contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 34px' }}>
              <ListItemButton
                component="button"
                type="button"
                data-testid="pdf-outline-entry"
                data-page={page ?? ''}
                data-depth={entry.depth}
                disabled={page === null || changing}
                selected={current}
                aria-current={current ? 'location' : undefined}
                onClick={() => { if (page !== null) onSelectPage(page); }}
                sx={{ minWidth: 0, textAlign: 'start', paddingInlineStart: (theme) => theme.spacing(2 + Math.min(entry.depth, 8) * 2), paddingInlineEnd: setPageLabel ? 0.5 : 2, py: 0.5 }}
              >
                <ListItemText
                  primary={entry.title || '—'}
                  primaryTypographyProps={{ variant: 'body2', fontWeight: entry.depth === 0 ? 600 : 400, sx: { overflowWrap: 'anywhere' } }}
                />
                <Typography variant="caption" color="text.secondary" sx={{ marginInlineStart: (theme) => theme.spacing(2), flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                  {page ?? t('tocNoPage')}
                </Typography>
              </ListItemButton>
              {setPageLabel && (
                <IconButton type="button" size="small" aria-label={setPageLabel} title={setPageLabel} disabled={changing}
                  onClick={() => void model.setEntryPage(entry.key, currentPage, pageCount)}>
                  <SaveOutlinedIcon sx={{ fontSize: 16 }} />
                </IconButton>
              )}
            </ListItem>;
          })}
        </List>
      )}
    </Box>
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, py: 0.75, paddingInlineStart: 1, paddingInlineEnd: 3, borderTop: 1, borderColor: 'divider' }}>
      {/* Remount the controls so an edit click cannot submit the newly opened form. */}
      {mode === 'view' ? <>
        {!loading && <Button onClick={model.regenerate} disabled={changing}>{t(RSC.VIEWER_OUTLINE_REGENERATE_BUTTON)}</Button>}
        {!loading && canSave && <Button onClick={model.edit} disabled={changing}>{t(RSC.VIEWER_OUTLINE_EDIT_BUTTON)}</Button>}
        {!loading && canSave && result.status === 'ok' && <Button color="error" onClick={model.confirmDelete} disabled={changing}>{t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}</Button>}
      </> : <Box key={mode} sx={{ display: 'flex', gap: 0.5, marginInlineStart: 'auto' }}>
        <Button onClick={model.cancel} disabled={changing}>{t('cancel')}</Button>
        {mode === 'edit'
          ? <Button variant="contained" type="submit" form={editorId} disabled={changing || !draft.length}>{t('save')}</Button>
          : <Button variant="contained" color="error" onClick={model.remove} disabled={changing}>{t('delete')}</Button>}
      </Box>}
    </Box>
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper>;
});

export default PdfOutlineDialog;
