import { usePhoneViewer } from '../../hooks/usePhoneViewer.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { type ReactElement, memo, useEffect, useId, useMemo, useSyncExternalStore } from 'react';
import {
  Alert, AlertTitle, Box, Button, IconButton, LinearProgress,
  List, TextField, Typography, useTheme,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined';
import { BOOK_OUTLINE_MAX_DEPTH, BOOK_OUTLINE_MAX_ENTRIES, BOOK_OUTLINE_MAX_TITLE_LENGTH, type BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { ViewerPopupFrame } from '../viewer-popup/ViewerPopupFrame.js';
import { type PdfitI18n, usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOutlineModel, type OutlineModel } from '../../viewer/outlineModel.js';
import { MAX_OUTLINE_TEXT_LENGTH } from '../../../common/outlines/bookstoreOutline.js';
import type { OutlineReader, PdfOutlineStorage } from '../../viewer/storedOutline.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { PdfOutlineProgress } from './PdfOutlineProgress.js';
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

// Preserve the mounted list and scroll position without rebuilding hidden rows.
// Always use the latest page, callbacks and outline when the dialog reopens.
const OutlineRows = memo(function OutlineRows({ render, children }: {
  open: boolean; render: boolean; inputs: readonly unknown[]; children: () => ReactElement;
}) {
  return render ? children() : null;
}, (previous, next) => !next.open || (previous.render && previous.inputs.every((value, i) => Object.is(value, next.inputs[i]))));

// Keep room for titles at all 32 levels, including in a narrow popup.
function indent(depth: number) {
  return `min(${depth * 12}px, ${depth + 3}%)`;
}

const outlineActions = {
  fontSize: '12px',
  '& .MuiButton-root': { fontSize: '12px', minWidth: 0, px: 1, py: 0.25 },
  '& .outline-action': {
    display: 'inline-flex', flexShrink: 0, alignItems: 'center', justifyContent: 'center',
    width: 20, height: 19, p: 0, border: 0, borderRadius: '50%', bgcolor: 'transparent', color: 'action.active', cursor: 'pointer',
    '& svg': { fontSize: '15px' },
    '&:enabled:hover': { bgcolor: 'action.hover' },
    '&:disabled': { color: 'action.disabled', cursor: 'not-allowed' },
  },
} as const;

function focusNewTitle(input: HTMLInputElement | null) {
  if (!input) return;
  input.focus({ preventScroll: true });
  const body = input.closest('[data-popup-body]');
  if (!body) return;
  const bounds = body.getBoundingClientRect();
  const row = input.getBoundingClientRect();
  if (row.bottom > bounds.bottom) body.scrollTop += row.bottom - bounds.bottom + 4;
  else if (row.top < bounds.top) body.scrollTop -= bounds.top - row.top + 4;
}

const OutlineEditRow = memo(function OutlineEditRow({ id, entry, depth, index, model, currentPage, pageCount, full, t }: {
  id: number;
  entry?: BookOutlineEntry;
  depth: number;
  index: number;
  model: OutlineModel;
  currentPage: number;
  pageCount: number;
  full: boolean;
  t: PdfitI18n['t'];
}) {
  const outdent = t(RSC.VIEWER_OUTLINE_OUTDENT_BUTTON);
  const indentMore = t(RSC.VIEWER_OUTLINE_INDENT_BUTTON);
  const insert = t(RSC.VIEWER_OUTLINE_INSERT_BELOW_BUTTON);
  const remove = t(RSC.VIEWER_OUTLINE_REMOVE_ENTRY_BUTTON, { number: index + 1 });
  return <div className="outline-row" data-testid="pdf-outline-edit-row"
    style={{ paddingInlineStart: indent(depth) }}>
    <input name={`title-${id}`} aria-label={t(RSC.VIEWER_OUTLINE_ENTRY_TITLE_LABEL)} required
      defaultValue={entry?.title ?? ''} ref={entry ? undefined : focusNewTitle} maxLength={BOOK_OUTLINE_MAX_TITLE_LENGTH} style={{ flex: 1 }} />
    <input name={`page-${id}`} aria-label={t(RSC.VIEWER_OUTLINE_ENTRY_PAGE_LABEL)} type="number"
      defaultValue={entry ? (entry.page ?? '') : currentPage} min={1} max={pageCount} step={1} />
    <button className="outline-action" type="button" aria-label={outdent} title={outdent}
      disabled={depth === 0} onClick={() => model.shiftDepth(index, -1)}><ChevronLeftIcon /></button>
    <span className="outline-level" title={t(RSC.VIEWER_OUTLINE_ENTRY_LEVEL_LABEL)}>{depth + 1}</span>
    <button className="outline-action" type="button" aria-label={indentMore} title={indentMore}
      disabled={depth >= BOOK_OUTLINE_MAX_DEPTH - 1} onClick={() => model.shiftDepth(index, 1)}><ChevronRightIcon /></button>
    <button className="outline-action" type="button" aria-label={insert} title={insert}
      disabled={full} onClick={() => model.insertBelow(index)}>
      <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 7h8M6 3v8M14 5v12m-4-4 4 4 4-4" />
      </svg>
    </button>
    <button className="outline-action" type="button" aria-label={remove} title={remove}
      onClick={() => model.removeRow(index)}><DeleteOutlineIcon /></button>
  </div>;
});

const PdfOutlineDialog = memo(function PdfOutlineDialog({ id, bookKey, open, readOutline, storage, pageCount, currentPage, onSelectPage, onClose }: Props) {
  const phone = usePhoneViewer();
  const { t, language } = usePdfitI18n();
  const theme = useTheme();
  const editorId = useId();
  const importId = useId();
  const logId = useId();
  const model = getOutlineModel(readOutline, storage);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { visibleOutline: result, canSave, draft, error, mode, pending } = model;
  const chapterStarts = useMemo(() => {
    if (result?.status !== 'ok' || (mode !== 'view' && mode !== 'review')) return [];
    return result.entries.filter((entry): entry is BookOutlineEntry & { page: number } => entry.page !== null)
      .sort((left, right) => left.page - right.page);
  }, [mode, result]);
  const changing = pending === 'change';
  const automatic = mode === 'auto' || (mode === 'review' && !!model.autoRange);
  const autoErrors = { missing: RSC.VIEWER_OUTLINE_MISSING_ALERT, range: RSC.VIEWER_OUTLINE_RANGE_ALERT, read: 'tocFailedError' } as const;
  const busy = pending !== null || (mode === 'view' && model.needsLoad);
  const setPageLabel = mode === 'view' && canSave && currentPage >= 1 && currentPage <= pageCount
    ? t(RSC.VIEWER_OUTLINE_SET_CURRENT_PAGE_BUTTON, { page: currentPage })
    : null;
  const messages = {
    empty: 'tocFailedEmpty', read: 'tocFailedError',
    conflict: RSC.VIEWER_OUTLINE_CONFLICT_ALERT, write: RSC.VIEWER_OUTLINE_WRITE_FAILED_ALERT, invalid: RSC.VIEWER_OUTLINE_INVALID_ALERT,
    invalidRaw: RSC.VIEWER_OUTLINE_INVALID_RAW_ALERT, invalidOffset: RSC.VIEWER_OUTLINE_INVALID_OFFSET_ALERT,
  } as const;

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

  if (!keepOutline) return null;
  return <ViewerPopupFrame key={bookKey} kind="outline" bookKey={bookKey} id={id} testId="pdf-outline-dialog"
    position="absolute" sx={outlineActions} title={t('tableOfContents')} moveLabel={t(RSC.VIEWER_OUTLINE_MOVE_LABEL)}
    defaultRect={defaultOutlineRect} minWidth={300} minHeight={260} open={open} focusKey={model}
    headerSx={{ py: 0.25, gap: 0.5, '& h2': { fontSize: '12px' },
      '& .MuiIconButton-root': { p: '4px' }, '& .MuiSvgIcon-root': { fontSize: '16px' } }}
    actions={<Box key={mode} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 0.25 }}>
      {mode === 'view' ? <>
        <ViewerPopupRefreshButton onRefresh={model.load} busy={busy} />
        <IconButton size="small" title={t(RSC.VIEWER_OUTLINE_AUTO_BUTTON)} aria-label={t(RSC.VIEWER_OUTLINE_AUTO_BUTTON)}
          disabled={busy || !canSave || !pageCount} onClick={() => void model.buildFromPages(pageCount)}><AddIcon /></IconButton>
        <IconButton size="small" title={t(RSC.VIEWER_OUTLINE_EDIT_BUTTON)} aria-label={t(RSC.VIEWER_OUTLINE_EDIT_BUTTON)}
          disabled={busy || !canSave} onClick={model.edit}><EditOutlinedIcon /></IconButton>
        <IconButton size="small" title={t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)} aria-label={t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}
          disabled={busy || !canSave || result?.status !== 'ok'} onClick={model.confirmDelete}><DeleteOutlineIcon /></IconButton>
      </> : mode === 'review' && busy ? (
        <Button onClick={model.finishImportMatching}>{t(RSC.VIEWER_OUTLINE_STOP_MATCH_BUTTON)}</Button>
      ) : <>
        <Button onClick={model.cancel} disabled={changing}>{t('cancel')}</Button>
        {mode === 'auto' && !busy && <Button onClick={() => void model.buildFromPages(pageCount)} disabled={model.needsLoad}>{t('tocRetry')}</Button>}
        {mode === 'import' && <Button variant="contained" type="submit" form={importId} disabled={!model.rawText.trim()}>{t(RSC.VIEWER_OUTLINE_EXTRACT_BUTTON)}</Button>}
        {mode === 'review' && <Button variant="contained" disabled={model.needsLoad} onClick={model.edit}>{t(RSC.VIEWER_OUTLINE_REVIEW_BUTTON)}</Button>}
        {mode === 'edit' && <Button variant="contained" type="submit" form={editorId} disabled={changing || error === 'conflict'}>{t('save')}</Button>}
        {mode === 'delete' && <Button variant="contained" color="error" onClick={model.remove} disabled={changing || error === 'conflict'}>{t(RSC.VIEWER_OUTLINE_DELETE_BUTTON)}</Button>}
      </>}
    </Box>}
    closeDisabled={changing} onClose={close}
  >
    {changing && <LinearProgress aria-label={t('tableOfContents')} />}
    {error && <DismissibleAlert severity="error" sx={{ m: 2 }}>{t(messages[error])}</DismissibleAlert>}
    <Box data-popup-body="" sx={{ flex: 1, minHeight: 0, overflow: 'auto', overflowAnchor: mode === 'edit' ? 'none' : 'auto' }}>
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
        <Box component="form" id={editorId} sx={{ px: 1, py: 0.5 }} onSubmit={(event) => {
          event.preventDefault();
          void model.save(new FormData(event.currentTarget), pageCount);
        }}>
          <Box component="fieldset" disabled={changing} sx={{
            m: 0, p: 0, border: 0, minWidth: 0,
            '& .outline-row': { display: 'flex', alignItems: 'center', gap: '2px',
              contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 19px' },
            '& input': { boxSizing: 'border-box', height: '15px', minWidth: 0, px: '3px', py: 0,
              fontFamily: 'inherit', fontSize: '12px', lineHeight: '13px', color: 'text.primary',
              bgcolor: 'transparent', border: 1, borderColor: 'divider', borderRadius: '3px',
              '&:focus': { borderColor: 'primary.main', outline: 'none' } },
            '& input[type=number]': { width: '48px', textAlign: 'end', appearance: 'textfield',
              '&::-webkit-inner-spin-button, &::-webkit-outer-spin-button': { appearance: 'none', m: 0 } },
            '& .outline-level': { width: '16px', textAlign: 'center', fontVariantNumeric: 'tabular-nums', color: 'text.secondary' },
          }}>
            {draft.map(({ id, entry, depth }, index) => (
              <OutlineEditRow key={id} id={id} index={index} entry={entry} depth={depth} model={model}
                currentPage={currentPage} pageCount={pageCount} full={draft.length >= BOOK_OUTLINE_MAX_ENTRIES} t={t} />
            ))}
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
        <OutlineRows open={open} render={open || result.entries.length <= 150} inputs={[theme, result, currentKey, setPageLabel, changing, busy, language, t,
          onSelectPage, model, currentPage, pageCount]}>{() => <List dense aria-label={t('tableOfContents')} data-testid="pdf-outline-list" data-source={result.source ?? ''} sx={{
            py: '3px',
            '& > li': { display: 'flex', alignItems: 'center', paddingInlineEnd: '6px', paddingInlineStart: '8px',
              contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 20px' },
            '& .outline-entry': {
              display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, border: 0, color: 'inherit',
              bgcolor: 'transparent', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit', fontSize: '12px', lineHeight: '16px',
              paddingInlineEnd: '4px', py: '2px',
              '&:enabled:hover': { bgcolor: 'action.hover' },
              '&[aria-current]': { bgcolor: 'action.selected' },
              '&:disabled': { cursor: 'default' },
              '&:disabled:not([data-page=""])': { opacity: 0.38 },
              '& > span:first-child': { flex: 1, overflowWrap: 'anywhere' },
              '&[data-depth="0"] > span:first-child': { fontWeight: 600 },
              '& > span:last-child': { color: 'text.secondary', marginInlineStart: '8px',
                flexShrink: 0, fontVariantNumeric: 'tabular-nums' },
            },
          }}>
          {result.entries.map((entry) => {
            const { page } = entry;
            return <li key={entry.key}>
              <button className="outline-entry" type="button" data-testid="pdf-outline-entry"
                data-page={page ?? ''} data-depth={entry.depth} disabled={page === null || changing}
                aria-current={entry.key === currentKey ? 'location' : undefined}
                onClick={() => { if (page !== null) { onSelectPage(page); if (phone) close(); } }}
                style={{ paddingInlineStart: indent(entry.depth) }}>
                <span>{entry.title || '—'}</span>
                <span>{page ?? t('tocNoPage')}</span>
              </button>
              {setPageLabel && (
                <button className="outline-action" type="button" aria-label={setPageLabel} title={setPageLabel} disabled={busy}
                  onClick={() => void model.setEntryPage(entry.key, currentPage, pageCount)}>
                  <SaveOutlinedIcon />
                </button>
              )}
            </li>;
          })}
        </List>}</OutlineRows></>
      )}
    </Box>
  </ViewerPopupFrame>;
});

export default PdfOutlineDialog;
