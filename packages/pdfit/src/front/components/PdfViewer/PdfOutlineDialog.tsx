import { usePhoneViewer } from '../../hooks/usePhoneViewer.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { type ReactElement, memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert, AlertTitle, Box, Button, IconButton, LinearProgress,
  List, TextField, Tooltip, Typography, useTheme,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import AutoStoriesOutlinedIcon from '@mui/icons-material/AutoStoriesOutlined';
import AutoStoriesIcon from '@mui/icons-material/AutoStories';
import BlockOutlinedIcon from '@mui/icons-material/BlockOutlined';
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined';
import { BOOK_OUTLINE_MAX_DEPTH, BOOK_OUTLINE_MAX_ENTRIES, BOOK_OUTLINE_MAX_TITLE_LENGTH, type BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { ViewerPopupFrame } from '../viewer-popup/ViewerPopupFrame.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOutlineModel } from '../../viewer/outlineModel.js';
import { MAX_OUTLINE_TEXT_LENGTH } from '../../../common/outlines/bookstoreOutline.js';
import type { OutlineReader, PdfOutlineStorage } from '../../viewer/storedOutline.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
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
const OutlineRows = memo(function OutlineRows({ render, children }: {
  open: boolean; render: boolean; inputs: readonly unknown[]; children: () => ReactElement;
}) {
  return render ? children() : null;
}, (previous, next) => !next.open || (previous.render && previous.inputs.every((value, i) => Object.is(value, next.inputs[i]))));

// Share the theme rules across all rows instead of constructing four MUI buttons per entry.
const outlineActions = {
  '& .outline-action': {
    display: 'inline-flex', flexShrink: 0, alignItems: 'center', justifyContent: 'center',
    p: '5px', border: 0, borderRadius: '50%', bgcolor: 'transparent', color: 'action.active', cursor: 'pointer',
    '&[data-comic-status="published"]': { color: 'success.main' },
    '&:enabled:not([aria-disabled]):hover': { bgcolor: 'action.hover' },
    '&:disabled, &[aria-disabled]': { color: 'action.disabled', cursor: 'not-allowed' },
  },
} as const;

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
    <button className="outline-action" type="button" aria-label={label} aria-disabled data-comic-status={state}>
      <BlockOutlinedIcon style={{ fontSize: 18 }} />
    </button>
  </Tooltip>;
  const Icon = state === 'published' ? AutoStoriesIcon : AutoStoriesOutlinedIcon;
  return <button className="outline-action" type="button" aria-label={label} title={label} disabled={disabled}
    data-comic-status={state} onClick={() => { if (book) comic.show(book, section, language); }}>
    <Icon style={{ fontSize: 18 }} />
  </button>;
});

const PdfOutlineDialog = memo(function PdfOutlineDialog({ id, bookKey, open, readOutline, storage, comicBook, pageCount, currentPage, onSelectPage, onClose }: Props) {
  const phone = usePhoneViewer();
  const { t, language } = usePdfitI18n();
  const theme = useTheme();
  const editorId = useId();
  const importId = useId();
  const logId = useId();
  const logButtonRef = useRef<HTMLButtonElement>(null);
  const [logOpen, setLogOpen] = useState(false);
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
    if (result?.status !== 'ok' || (mode !== 'view' && mode !== 'review')) return [];
    return result.entries.filter((entry): entry is BookOutlineEntry & { page: number } => entry.page !== null)
      .sort((left, right) => left.page - right.page);
  }, [mode, result]);
  const changing = pending === 'change';
  const automatic = mode === 'auto' || (mode === 'review' && !!model.autoRange);
  const autoErrors = { missing: RSC.VIEWER_OUTLINE_MISSING_ALERT, range: RSC.VIEWER_OUTLINE_RANGE_ALERT, read: 'tocFailedError' } as const;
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

  useEffect(() => { setLogOpen(false); }, [open, model]);
  useEffect(() => storage?.subscribeChanges?.(model.invalidate), [storage, model]);
  useEffect(() => {
    if (open || !pageCount || !storage || !model.needsLoad || pending || mode !== 'view') return;
    const timer = setTimeout(() => { if (!document.hidden) void model.prepareStored(); }, 350);
    return () => clearTimeout(timer);
  }, [open, !!pageCount, storage, model, pending, mode, model.needsLoad]);
  useEffect(() => {
    if (open && model.needsLoad && !pending && mode === 'view') void model.load();
  }, [open, model, pending, mode, model.needsLoad]);

  const close = () => {
    if (changing) return;
    if (mode !== 'view' || error) model.cancel();
    if (document.activeElement === document.body || document.getElementById(id)?.contains(document.activeElement)) {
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
    return <button className="outline-action" type="button" aria-label={label} title={label} disabled={disabled}
      onClick={() => { if (comicBook) comic.show(comicBook, section, language, true); }}>
      <EditOutlinedIcon style={{ fontSize: 16 }} />
    </button>;
  };

  return <>{keepOutline && <ViewerPopupFrame key={bookKey} kind="outline" bookKey={bookKey} id={id} testId="pdf-outline-dialog"
    position="absolute" sx={outlineActions} title={t('tableOfContents')} moveLabel={t(RSC.VIEWER_OUTLINE_MOVE_LABEL)}
    defaultRect={defaultOutlineRect} minWidth={300} minHeight={260} open={open} focusKey={model}
    actions={<ViewerPopupRefreshButton onRefresh={model.load} busy={busy} disabled={mode !== 'view'} />}
    closeDisabled={changing} onClose={close}
    onEscape={() => {
      if (logVisible) {
        setLogOpen(false);
        logButtonRef.current?.focus({ preventScroll: true });
      } else {
        close();
      }
    }}
  >
    {changing && <LinearProgress aria-label={t('tableOfContents')} />}
    {error && <DismissibleAlert severity="error" sx={{ m: 2 }}>{t(messages[error])}</DismissibleAlert>}
    <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
      <Box data-popup-body="" sx={{ height: '100%', overflow: 'auto' }}>
      {automatic && (pending ? (
        <Box sx={{ p: 2, '& > section': { position: 'static', boxShadow: 'none', border: 0, bgcolor: 'transparent' } }}>
          <LinearProgress aria-label={t(RSC.VIEWER_OUTLINE_AUTO_BUTTON)} />
          <PdfOutlineProgress id={logId} progress={model.progress} linked={0} total={0} retained={false} />
        </Box>
      ) : (
        <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>
          {model.autoError && <Alert severity="warning" sx={{ mb: 2 }}>{t(autoErrors[model.autoError])}</Alert>}
          <Box component="form" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}
            onSubmit={event => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void model.buildFromPages(pageCount, Number(form.get('start')), Number(form.get('end')));
            }}>
            {(['start', 'end'] as const).map(name => <TextField key={name} name={name} type="number" size="small" required
              label={t(name === 'start' ? RSC.VIEWER_OUTLINE_START_LABEL : RSC.VIEWER_OUTLINE_END_LABEL)}
              defaultValue={model.autoRange?.[name] ?? currentPage} inputProps={{ min: 1, max: pageCount, step: 1 }}
              InputLabelProps={{ shrink: true }} sx={{ width: '9rem', flexGrow: 1 }} />)}
            <Button type="submit" size="small" disabled={model.needsLoad}>{t(RSC.VIEWER_OUTLINE_RANGE_BUTTON)}</Button>
          </Box>
          {mode === 'review' && result?.status === 'ok' && <Typography role="status" variant="body2" sx={{ mt: 1.5 }}>
            {t(RSC.VIEWER_OUTLINE_LINKS_STATUS, { linked: chapterStarts.length, total: result.entries.length })}{' '}
            {t(RSC.VIEWER_OUTLINE_PREVIEW_MESSAGE)}
          </Typography>}
        </Box>
      ))}
      {mode === 'auto' ? null : mode === 'import' ? (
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
              const section = entry && !model.reviewingImport ? comicSections.get(entry.key) : undefined;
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
            <Box component="details" open={!automatic}>
            <Typography component="summary" variant="body2" color="text.secondary" sx={{ cursor: 'pointer', display: 'list-item' }}>{t(RSC.VIEWER_OUTLINE_APPLY_OFFSET_BUTTON)}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ my: 1 }}>{t(RSC.VIEWER_OUTLINE_OFFSET_MESSAGE)}</Typography>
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
          </Box>
        )}
        <OutlineRows open={open} render={open || result.entries.length <= 150} inputs={[theme, result, currentKey, comicSections, setPageLabel, changing, busy, language, t,
          onSelectPage, model, currentPage, pageCount, comicBook, comicQuery, comic]}>{() => <List dense aria-label={t('tableOfContents')} data-testid="pdf-outline-list" data-source={result.source ?? ''} sx={{
            py: 0.5,
            '& > li': { display: 'flex', alignItems: 'center', paddingInlineEnd: setPageLabel ? 1 : 0,
              contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 34px' },
            '& .outline-entry': {
              display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, border: 0, color: 'inherit',
              bgcolor: 'transparent', cursor: 'pointer', textAlign: 'start', typography: 'body2',
              paddingInlineEnd: setPageLabel ? 0.5 : 2, py: 1,
              '&:enabled:hover': { bgcolor: 'action.hover' },
              '&[aria-current]': { bgcolor: 'action.selected' },
              '&:disabled': { cursor: 'default' },
              '&:disabled:not([data-page=""])': { opacity: 0.38 },
              '& > span:first-child': { flex: 1, overflowWrap: 'anywhere' },
              '&[data-depth="0"] > span:first-child': { fontWeight: 600 },
              '& > span:last-child': { typography: 'caption', color: 'text.secondary', marginInlineStart: 2,
                flexShrink: 0, fontVariantNumeric: 'tabular-nums' },
            },
          }}>
          {result.entries.map((entry) => {
            const { page } = entry;
            const section = comicSections.get(entry.key);
            return <li key={entry.key}>
              <button className="outline-entry" type="button" data-testid="pdf-outline-entry"
                data-page={page ?? ''} data-depth={entry.depth} disabled={page === null || changing}
                aria-current={entry.key === currentKey ? 'location' : undefined}
                onClick={() => { if (page !== null) { onSelectPage(page); if (phone) close(); } }}
                style={{ paddingInlineStart: theme.spacing(2 + Math.min(entry.depth, 8) * 2) }}>
                <span>{entry.title || '—'}</span>
                <span>{page ?? t('tocNoPage')}</span>
              </button>
              {setPageLabel && (
                <button className="outline-action" type="button" aria-label={setPageLabel} title={setPageLabel} disabled={busy}
                  onClick={() => void model.setEntryPage(entry.key, currentPage, pageCount)}>
                  <SaveOutlinedIcon style={{ fontSize: 16 }} />
                </button>
              )}
              {section && <>{manualComicButton(section, busy)}{comicButton(section, busy)}</>}
            </li>;
          })}
        </List>}</OutlineRows></>
      )}
      </Box>
      {logVisible && <PdfOutlineProgress id={logId} progress={model.progress} linked={chapterStarts.length}
        total={result?.status === 'ok' ? result.entries.length : 0} retained={retained} />}
    </Box>
    {comicBook && <StudyComicEntryNotice model={comic} />}
    {/* Remount the controls so switching modes cannot submit the newly opened form. */}
    <Box component="footer" key={mode} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, py: 0.75, paddingInlineStart: 1, paddingInlineEnd: 3, borderTop: 1, borderColor: 'divider' }}>
      {mode === 'view' ? <>
        {logButton}
        {!busy && canSave && <Button disabled={!pageCount} onClick={() => void model.buildFromPages(pageCount)}>{t(RSC.VIEWER_OUTLINE_AUTO_BUTTON)}</Button>}
        {!busy && result && <Button onClick={model.regenerate}>{t(RSC.VIEWER_OUTLINE_REGENERATE_BUTTON)}</Button>}
        {!busy && canSave && <Button onClick={model.openImport}>{t(RSC.VIEWER_OUTLINE_IMPORT_BUTTON)}</Button>}
        {!busy && canSave && <Button onClick={model.edit}>{t(RSC.VIEWER_OUTLINE_EDIT_BUTTON)}</Button>}
        {comicBook && !busy && (currentSection
          ? comicButton(currentSection, false)
          : <IconButton type="button" size="small" aria-label={comicLabel} title={comicLabel} disabled>
            <AutoStoriesOutlinedIcon />
          </IconButton>)}
        {!busy && canSave && result?.status === 'ok' && <Button color="error" onClick={model.confirmDelete}>{t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}</Button>}
      </> : mode === 'auto' ? <>
        <Button onClick={model.cancel}>{t('cancel')}</Button>
        {!busy && <Button onClick={() => void model.buildFromPages(pageCount)} disabled={model.needsLoad}>{t('tocRetry')}</Button>}
      </> : mode === 'import' ? <>
        <Button onClick={model.cancel}>{t('cancel')}</Button>
        <Button variant="contained" type="submit" form={importId} disabled={!model.rawText.trim()}>{t(RSC.VIEWER_OUTLINE_EXTRACT_BUTTON)}</Button>
      </> : mode === 'review' ? <>
        {logButton}
        {busy ? (
          <Button onClick={model.finishImportMatching}>{t(RSC.VIEWER_OUTLINE_STOP_MATCH_BUTTON)}</Button>
        ) : <>
          <Button onClick={model.cancel}>{t('cancel')}</Button>
          {!automatic && <Button onClick={model.openImport}>{t(RSC.VIEWER_OUTLINE_RAW_LABEL)}</Button>}
          <Button variant="contained" disabled={model.needsLoad} onClick={model.edit}>{t(RSC.VIEWER_OUTLINE_REVIEW_BUTTON)}</Button>
        </>}
      </> : <Box key={mode} sx={{ display: 'flex', gap: 0.5, marginInlineStart: 'auto' }}>
        <Button onClick={model.cancel} disabled={changing}>{t('cancel')}</Button>
        {mode === 'edit'
          ? <Button variant="contained" type="submit" form={editorId} disabled={changing || error === 'conflict' || !draft.length}>{t('save')}</Button>
          : <Button variant="contained" color="error" onClick={model.remove} disabled={changing || error === 'conflict'}>{t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}</Button>}
      </Box>}
    </Box>
  </ViewerPopupFrame>}
  {comicBook && <>
    <StudyComicDialog model={comic} bookKey={bookKey} onPage={onSelectPage} />
    <StudyComicQueuePopup />
  </>}
  </>;
});

export default PdfOutlineDialog;
