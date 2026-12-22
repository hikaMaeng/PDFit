import { DismissibleAlert } from '../DismissibleAlert.js';
import { type ReactElement, memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert, AlertTitle, Box, Button, IconButton, LinearProgress,
  List, ListItem, ListItemButton, ListItemText, Paper, TextField, Tooltip, Typography,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import AutoStoriesOutlinedIcon from '@mui/icons-material/AutoStoriesOutlined';
import AutoStoriesIcon from '@mui/icons-material/AutoStories';
import BlockOutlinedIcon from '@mui/icons-material/BlockOutlined';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined';
import { BOOK_OUTLINE_MAX_DEPTH, BOOK_OUTLINE_MAX_ENTRIES, BOOK_OUTLINE_MAX_TITLE_LENGTH, type BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { ViewerPopupLayer, useViewerPopupGeometry } from '../../hooks/useViewerPopupGeometry.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOutlineModel } from '../../viewer/outlineModel.js';
import { MAX_OUTLINE_TEXT_LENGTH } from '../../../common/outlines/bookstoreOutline.js';
import type { OutlineReader, PdfOutlineStorage } from '../../viewer/storedOutline.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';
import { PdfOutlineProgress } from './PdfOutlineProgress.js';
import { RSC } from './resource.js';
import { comicSection, type ComicSection } from '../../../common/protocol/study-comic/index.js';
import { getStudyComicModel } from '../study-comic/model.js';
import { StudyComicDialog, StudyComicEntryNotice } from '../study-comic/StudyComicDialog.js';
import { StudyComicQueuePopup } from '../study-comic/StudyComicQueuePopup.js';
import { comicKeys } from '../study-comic/resource.js';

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
  comicBook?: { folder: string; filename: string; driveFileId?: string; sourceRevision?: string };
  pageCount: number;
  /** 1-based page of the reader's current position, used to mark the current chapter. */
  currentPage: number;
  /** Moves the viewer to a 1-based page. */
  onSelectPage: (page: number) => void;
  onClose: () => void;
};

// Preserve the mounted list and scroll position without rebuilding hidden rows.
// Always use the latest page, callbacks and outline when the dialog reopens.
const OutlineRows = memo(function OutlineRows({ open, children }: { open: boolean; children: () => ReactElement }) {
  return open ? children() : null;
}, (_, next) => !next.open);

const OutlineComicButton = memo(function OutlineComicButton({ comic, book, comicQuery, section, disabled }: {
  comic: ReturnType<typeof getStudyComicModel>;
  book: Props['comicBook'];
  comicQuery: string;
  section: ComicSection;
  disabled: boolean;
}) {
  const { t, language } = usePdfitI18n();
  const snapshot = () => [comic.outline.state(comicQuery, section.key),
    ...comic.outline.creationBlockers(comicQuery, section.key)].join('|');
  useSyncExternalStore(comic.outline.subscribe, snapshot, snapshot);
  const state = comic.outline.state(comicQuery, section.key);
  const labelKey = state === 'published' ? comicKeys.publishedSection
    : state === 'unpublished' ? comicKeys.unpublishedSection : comicKeys.openSection;
  const label = t(labelKey, { title: section.title });
  const blockers = comic.outline.creationBlockers(comicQuery, section.key);
  if (blockers.length) return <Tooltip describeChild title={<Box sx={{ display: 'grid', gap: 0.5 }}>
    {blockers.map(reason => <span key={reason}>{t(comicKeys[reason])}</span>)}
  </Box>}>
    <IconButton type="button" size="small" aria-label={label} aria-disabled
      data-comic-status={state} disableRipple sx={{ color: 'text.disabled', cursor: 'not-allowed' }}>
      <BlockOutlinedIcon sx={{ fontSize: 18 }} />
    </IconButton>
  </Tooltip>;
  const Icon = state === 'published' ? AutoStoriesIcon : AutoStoriesOutlinedIcon;
  return <IconButton type="button" size="small" aria-label={label} title={label}
    color={state === 'published' ? 'success' : 'default'} disabled={disabled}
    data-comic-status={state} onClick={() => { if (book) comic.show(book, section, language); }}>
    <Icon sx={{ fontSize: 18 }} />
  </IconButton>;
});

const PdfOutlineDialog = memo(function PdfOutlineDialog({ id, bookKey, open, readOutline, storage, comicBook, pageCount, currentPage, onSelectPage, onClose }: Props) {
  const { t, language } = usePdfitI18n();
  const editorId = useId();
  const importId = useId();
  const titleId = useId();
  const logId = useId();
  const headingRef = useRef<HTMLDivElement>(null);
  const logButtonRef = useRef<HTMLButtonElement>(null);
  const [logOpen, setLogOpen] = useState(false);
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind: 'outline', bookKey, defaultRect: defaultOutlineRect, minWidth: 300, minHeight: 260, open,
  });
  const model = getOutlineModel(readOutline, storage);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { visibleOutline: result, canSave, draft, error, mode, pending, retained, hasProgress } = model;
  const comic = getStudyComicModel(model);
  const comicSections = useMemo(() => {
    const sections = new Map<string, ComicSection>();
    if (!comicBook || (mode !== 'view' && mode !== 'edit') || result?.status !== 'ok' || !(result.source === 'stored' || result.saved)) return sections;
    for (const [index, entry] of result.entries.entries()) {
      const section = comicSection(result.entries, index, pageCount);
      if (section) sections.set(entry.key, section);
    }
    return sections;
  }, [comicBook?.folder, comicBook?.filename, mode, result, pageCount]);
  const comicFolder = comicBook?.folder;
  const comicFilename = comicBook?.filename;
  const comicQuery = comicBook ? new URLSearchParams({ folder: comicBook.folder, filename: comicBook.filename }).toString() : '';
  const hasComicSections = comicSections.size > 0;
  useEffect(() => {
    if (!open || !hasComicSections || comicFolder === undefined || comicFilename === undefined) return;
    return comic.outline.watch({ folder: comicFolder, filename: comicFilename });
  }, [open, hasComicSections, comic, comicFolder, comicFilename]);
  const chapterStarts = useMemo(() => {
    if (!open || result?.status !== 'ok' || (mode !== 'view' && mode !== 'review')) return [];
    return result.entries.filter((entry): entry is BookOutlineEntry & { page: number } => entry.page !== null)
      .sort((left, right) => left.page - right.page);
  }, [mode, open, result]);
  const changing = pending === 'change';
  const busy = pending !== null || (mode === 'view' && model.needsLoad);
  const logAvailable = hasProgress;
  const logVisible = logOpen && logAvailable && (mode === 'view' || mode === 'review');
  const logButton = <Button type="button" ref={logButtonRef} disabled={!logAvailable}
    aria-expanded={logVisible} aria-controls={logVisible ? logId : undefined}
    onClick={() => setLogOpen((previous) => !previous)}
    sx={{ '&[aria-expanded="true"]': { bgcolor: 'action.selected' } }}>
    {t(RSC.VIEWER_OUTLINE_SHOW_LOG_BUTTON)}
  </Button>;
  const setPageLabel = mode === 'view' && canSave && currentPage >= 1 && currentPage <= pageCount
    ? t(RSC.VIEWER_OUTLINE_SET_CURRENT_PAGE_BUTTON, { page: currentPage })
    : null;
  const messages = {
    empty: 'tocFailedEmpty', read: 'tocFailedError',
    conflict: RSC.VIEWER_OUTLINE_CONFLICT_ALERT, write: RSC.VIEWER_OUTLINE_WRITE_FAILED_ALERT, invalid: RSC.VIEWER_OUTLINE_INVALID_ALERT,
    invalidRaw: RSC.VIEWER_OUTLINE_INVALID_RAW_ALERT, invalidOffset: RSC.VIEWER_OUTLINE_INVALID_OFFSET_ALERT,
  } as const;

  useEffect(() => {
    setLogOpen(false);
    if (open) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [open, model]);
  useEffect(() => storage?.subscribeChanges?.(model.invalidate), [storage, model]);
  useEffect(() => {
    if (open && model.needsLoad && !pending && mode === 'view') void model.load();
  }, [open, model, pending, mode, model.needsLoad]);

  const close = () => {
    if (changing) return;
    if (mode !== 'view' || error) model.cancel();
    if (document.activeElement === document.body || popupRef.current?.contains(document.activeElement)) {
      document.getElementById(`${id}-trigger`)?.focus({ preventScroll: true });
    }
    onClose();
  };

  // Keep the existing list and its measured rows for the next open. See docs/api.md#table-of-contents-endpoints.
  const keepOutline = open || (mode === 'view' && result?.status === 'ok');

  // Equal starts keep the original outline order, so the last one remains the current chapter.
  let firstAfterPage = 0;
  let end = chapterStarts.length;
  while (firstAfterPage < end) {
    const middle = Math.floor((firstAfterPage + end) / 2);
    if (chapterStarts[middle].page <= currentPage) firstAfterPage = middle + 1;
    else end = middle;
  }
  const currentKey = chapterStarts[firstAfterPage - 1]?.key ?? null;
  const currentSection = currentKey ? comicSections.get(currentKey) : undefined;
  const comicLabel = t(comicKeys.open);
  const comicButton = (section: ComicSection, disabled: boolean) =>
    <OutlineComicButton comic={comic} book={comicBook} comicQuery={comicQuery} section={section} disabled={disabled} />;
  const manualComicButton = (section: ComicSection, disabled: boolean) => {
    const label = t(comicKeys.manual, { title: section.title });
    return <IconButton type="button" size="small" aria-label={label} title={label} disabled={disabled}
      onClick={() => { if (comicBook) comic.show(comicBook, section, language, true); }}>
      <EditOutlinedIcon sx={{ fontSize: 16 }} />
    </IconButton>;
  };

  return <>{keepOutline && <ViewerPopupLayer id={layerId}><Paper key={bookKey} ref={popupRef} id={id} role="dialog" aria-modal={false} aria-labelledby={titleId} data-testid="pdf-outline-dialog"
    elevation={16}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (logVisible) {
        setLogOpen(false);
        logButtonRef.current?.focus({ preventScroll: true });
      } else {
        close();
      }
    }}
    sx={{
      boxSizing: 'border-box', position: 'absolute',
      left: rect.x, top: rect.y, width: rect.width, height: rect.height,
      display: open ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden',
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
      <ViewerPopupRefreshButton onRefresh={model.load} busy={busy} disabled={mode !== 'view'} />
      <ViewerPopupCloseButton onClose={close} disabled={changing} />
    </Box>
    {changing && <LinearProgress aria-label={t('tableOfContents')} />}
    {error && <DismissibleAlert severity="error" sx={{ m: 2 }}>{t(messages[error])}</DismissibleAlert>}
    <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
      <Box sx={{ height: '100%', overflow: 'auto' }}>
      {mode === 'import' ? (
        <Box component="form" id={importId} sx={{ p: 2 }} onSubmit={(event) => {
          event.preventDefault();
          void model.extract();
        }}>
          <TextField autoFocus multiline minRows={7} maxRows={16} fullWidth value={model.rawText}
            label={t(RSC.VIEWER_OUTLINE_RAW_LABEL)} helperText={t(RSC.VIEWER_OUTLINE_RAW_MESSAGE)}
            inputProps={{ maxLength: MAX_OUTLINE_TEXT_LENGTH }} onChange={(event) => model.setRawText(event.target.value)} />
        </Box>
      ) : !result || (busy && result.status !== 'ok') ? (
        <Typography role="status" variant="body2" color="text.secondary" sx={{ px: 2, py: 3 }}>
          {t('tocLoading')}
        </Typography>
      ) : mode === 'delete' ? (
        <DismissibleAlert severity="warning" sx={{ m: 2 }}>{t(RSC.VIEWER_OUTLINE_DELETE_MESSAGE)}</DismissibleAlert>
      ) : mode === 'edit' ? (
        <Box component="form" id={editorId} sx={{ p: 2 }} onSubmit={(event) => {
          event.preventDefault();
          void model.save(new FormData(event.currentTarget), pageCount);
        }}>
          <Box component="fieldset" disabled={changing} sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
            {draft.map(({ id, entry }, index) => {
              const section = entry ? comicSections.get(entry.key) : undefined;
              return <Box key={id} data-testid="pdf-outline-edit-row" sx={{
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
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  {section && <>{manualComicButton(section, changing)}{comicButton(section, changing)}</>}
                  <IconButton type="button" aria-label={t(RSC.VIEWER_OUTLINE_REMOVE_ENTRY_BUTTON, { number: index + 1 })} onClick={() => model.removeRow(index)}>
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Box>
              </Box>;
            })}
            <Button type="button" disabled={changing || draft.length >= BOOK_OUTLINE_MAX_ENTRIES} onClick={model.addRow}>{t(RSC.VIEWER_OUTLINE_ADD_ENTRY_BUTTON)}</Button>
          </Box>
        </Box>
      ) : result.status === 'deleted' ? (
        <Alert severity="info" role="status" data-testid="pdf-outline-deleted" sx={{ m: 2 }}>{t(RSC.VIEWER_OUTLINE_DELETED_MESSAGE)}</Alert>
      ) : result.status === 'failed' ? (
        <Box sx={{ p: 2 }}>
          <DismissibleAlert
            severity="error"
            role="alert"
            key={result.reason} data-testid="pdf-outline-failed"
            data-reason={result.reason}
            action={result.reason === 'error' ? <Button color="inherit" size="small" disabled={changing} onClick={model.load}>{t('tocRetry')}</Button> : undefined}
          >
            <AlertTitle>{t('tocLoadFailed')}</AlertTitle>
            {t(result.reason === 'empty' ? 'tocFailedEmpty' : 'tocFailedError')}
          </DismissibleAlert>
        </Box>
      ) : (
        <>
        {mode === 'review' && !busy && model.hasUnlinkedPrintedPages && (
          <Box component="form" sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }} onSubmit={(event) => {
            event.preventDefault();
            model.applyImportOffset(new FormData(event.currentTarget), pageCount);
          }}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t(RSC.VIEWER_OUTLINE_OFFSET_MESSAGE)}</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
              <TextField name="printed" size="small" type="number" required sx={{ width: '9rem' }}
                InputLabelProps={{ shrink: true }}
                label={t(RSC.VIEWER_OUTLINE_PRINTED_PAGE_LABEL)} inputProps={{ min: 1, max: 9999, step: 1 }} />
              <TextField name="physical" size="small" type="number" required sx={{ width: '9rem' }}
                InputLabelProps={{ shrink: true }}
                label={t(RSC.VIEWER_OUTLINE_PHYSICAL_PAGE_LABEL)} inputProps={{ min: 1, max: pageCount, step: 1 }} />
              <Button type="submit" size="small">{t(RSC.VIEWER_OUTLINE_APPLY_OFFSET_BUTTON)}</Button>
            </Box>
          </Box>
        )}
        <OutlineRows open={open}>{() => <List dense aria-label={t('tableOfContents')} data-testid="pdf-outline-list" data-source={result.source ?? ''} sx={{ py: 0.5 }}>
          {result.entries.map((entry) => {
            const current = entry.key === currentKey;
            const { page } = entry;
            const section = comicSections.get(entry.key);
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
                sx={{
                  minWidth: 0, textAlign: 'start', paddingInlineStart: (theme) => theme.spacing(2 + Math.min(entry.depth, 8) * 2),
                  paddingInlineEnd: setPageLabel ? 0.5 : 2, py: 0.5,
                  ...(page === null && { '&.Mui-disabled': { opacity: 1 } }),
                }}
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
                <IconButton type="button" size="small" aria-label={setPageLabel} title={setPageLabel} disabled={busy}
                  onClick={() => void model.setEntryPage(entry.key, currentPage, pageCount)}>
                  <SaveOutlinedIcon sx={{ fontSize: 16 }} />
                </IconButton>
              )}
              {section && <>{manualComicButton(section, busy)}{comicButton(section, busy)}</>}
            </ListItem>;
          })}
        </List>}</OutlineRows></>
      )}
      </Box>
      {logVisible && <PdfOutlineProgress id={logId} progress={model.progress} linked={chapterStarts.length}
        total={result?.status === 'ok' ? result.entries.length : 0} retained={retained} />}
    </Box>
    {comicBook && <StudyComicEntryNotice model={comic} />}
    {/* Remount the controls so switching modes cannot submit the newly opened form. */}
    <Box key={mode} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, py: 0.75, paddingInlineStart: 1, paddingInlineEnd: 3, borderTop: 1, borderColor: 'divider' }}>
      {mode === 'view' ? <>
        {logButton}
        {!busy && result && <Button onClick={model.regenerate}>{t(RSC.VIEWER_OUTLINE_REGENERATE_BUTTON)}</Button>}
        {!busy && canSave && <Button onClick={model.openImport}>{t(RSC.VIEWER_OUTLINE_IMPORT_BUTTON)}</Button>}
        {!busy && canSave && <Button onClick={model.edit}>{t(RSC.VIEWER_OUTLINE_EDIT_BUTTON)}</Button>}
        {comicBook && !busy && (currentSection
          ? comicButton(currentSection, false)
          : <IconButton type="button" size="small" aria-label={comicLabel} title={comicLabel} disabled>
            <AutoStoriesOutlinedIcon />
          </IconButton>)}
        {!busy && canSave && result?.status === 'ok' && <Button color="error" onClick={model.confirmDelete}>{t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}</Button>}
      </> : mode === 'import' ? <>
        <Button onClick={model.cancel}>{t('cancel')}</Button>
        <Button variant="contained" type="submit" form={importId} disabled={!model.rawText.trim()}>{t(RSC.VIEWER_OUTLINE_EXTRACT_BUTTON)}</Button>
      </> : mode === 'review' ? <>
        {logButton}
        {busy ? (
          <Button onClick={model.finishImportMatching}>{t(RSC.VIEWER_OUTLINE_STOP_MATCH_BUTTON)}</Button>
        ) : <>
          <Button onClick={model.cancel}>{t('cancel')}</Button>
          <Button onClick={model.openImport}>{t(RSC.VIEWER_OUTLINE_RAW_LABEL)}</Button>
          <Button variant="contained" onClick={model.edit}>{t(RSC.VIEWER_OUTLINE_REVIEW_BUTTON)}</Button>
        </>}
      </> : <Box key={mode} sx={{ display: 'flex', gap: 0.5, marginInlineStart: 'auto' }}>
        <Button onClick={model.cancel} disabled={changing}>{t('cancel')}</Button>
        {mode === 'edit'
          ? <Button variant="contained" type="submit" form={editorId} disabled={changing || error === 'conflict' || !draft.length}>{t('save')}</Button>
          : <Button variant="contained" color="error" onClick={model.remove} disabled={changing || error === 'conflict'}>{t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}</Button>}
      </Box>}
    </Box>
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper></ViewerPopupLayer>}
  {comicBook && <>
    <StudyComicDialog model={comic} bookKey={bookKey} onPage={onSelectPage} />
    <StudyComicQueuePopup />
  </>}
  </>;
});

export default PdfOutlineDialog;
