import { DismissibleAlert } from '../DismissibleAlert.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, CircularProgress, LinearProgress, Paper, Portal, Stack, TextField, Typography } from '@mui/material';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { BOOK_INDEX_MAX_ENTRIES, BOOK_INDEX_MAX_TERM_LENGTH } from '../../../common/protocol/book-index/index.js';
import { ViewerPopupLayer, useViewerPopupGeometry } from '../../hooks/useViewerPopupGeometry.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { groupBookIndexEntries, indexJumpLabels, prepareBookIndexEntries } from '../../model/book-index/groups.js';
import type { BookIndexModel } from '../../model/book-index/model.js';
import { INDEX_OCR_TEXT_LIMIT } from '../../model/book-index/parseOcrIndex.js';
import { ViewerPopupCloseButton, VIEWER_POPUP_CLOSE_INSET } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { BookIndexList } from './BookIndexList.js';
import { RSC } from './resource.js';

const messages = {
  load: RSC.VIEWER_INDEX_LOAD_ALERT, save: RSC.VIEWER_INDEX_SAVE_ALERT, conflict: RSC.VIEWER_INDEX_CONFLICT_ALERT,
  unsupported: RSC.VIEWER_INDEX_UNSUPPORTED_ALERT, entry: RSC.VIEWER_INDEX_ENTRY_ALERT, offset: RSC.VIEWER_INDEX_OFFSET_ALERT,
  limit: RSC.VIEWER_INDEX_LIMIT_ALERT, import: RSC.VIEWER_INDEX_IMPORT_ALERT,
};

export function BookIndexPopup({ id, bookKey, model, toolbar, pageCount, onPage, close }: {
  id: string; bookKey: string; model: BookIndexModel; pageCount: number; onPage: (page: number) => void; close: () => void;
  toolbar: HTMLElement | null;
}) {
  const { t, language } = usePdfitI18n();
  const titleId = useId();
  const sectionId = useId();
  const focusHeading = useCallback((heading: HTMLElement | null) => heading?.focus({ preventScroll: true }), []);
  const body = useRef<HTMLDivElement>(null);
  const [toolbarBottom, setToolbarBottom] = useState(() => toolbar?.getBoundingClientRect().bottom ?? 84);
  useLayoutEffect(() => {
    if (!toolbar) return;
    const measure = () => setToolbarBottom(toolbar.getBoundingClientRect().bottom);
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [toolbar]);
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind: 'index', bookKey, minWidth: 300, minHeight: 260, open: true,
    defaultRect: ({ width, height }) => {
      const panelWidth = Math.min(540, width - 16);
      const y = Math.round(toolbarBottom) + 8;
      return { x: width - panelWidth - 8, y, width: panelWidth, height: Math.min(660, height - y - 8) };
    },
  });
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { mode, pending, error, entry, review, filter, rawText, savedIndex } = model;
  const editing = mode === 'edit';
  const importing = mode === 'import';
  const resetting = mode === 'reset';
  const available = !pending && error !== 'load' && error !== 'unsupported';
  const firstPdfPage = editing ? model.getDraftFirstPdfPage(pageCount) : savedIndex.firstPdfPage;
  const entries = editing ? model.draft : savedIndex.entries;
  const prepared = useMemo(() => prepareBookIndexEntries(entries, language), [entries, language]);
  const grouped = useMemo(() => groupBookIndexEntries(prepared, filter), [prepared, filter]);
  const showList = editing || (mode === 'view' && available);

  useEffect(() => {
    void model.load();
  }, [model]);
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [mode, entry?.previous]);

  const beginImport = () => {
    if (!editing) model.edit();
    model.importText();
  };

  const closePopup = () => {
    if (resetting) {
      if (pending) return;
      model.cancel();
    }
    close();
  };

  const jumpToSection = (id: string) => {
    const scroller = body.current;
    const section = scroller?.ownerDocument.getElementById(id);
    if (!scroller || !section) return;
    const inset = Number.parseFloat(getComputedStyle(scroller).paddingTop);
    scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - inset;
    section.focus({ preventScroll: true });
  };

  return <Portal>
    <ViewerPopupLayer id={layerId}><Paper ref={popupRef} id={id} role="dialog" aria-modal={false} aria-labelledby={titleId} elevation={16}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        if (resetting) {
          if (!pending) model.cancel();
        } else close();
      }}
      sx={{
        position: 'fixed', top: rect.y, left: rect.x, width: rect.width, height: rect.height,
        boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden',
        bgcolor: 'background.paper', backgroundImage: 'none', border: 1, borderColor: 'divider', borderRadius: 2,
      }}>
      <Box component="header" ref={focusHeading} dir="ltr" {...viewerPopupTitleBarProps(moveHandleProps, t(RSC.VIEWER_INDEX_MOVE_LABEL))}
        sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: 0.75, pl: 1.5,
          paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
        <DragIndicatorIcon fontSize="small" color="action" />
        <Typography id={titleId} component="h2" dir="auto" variant="subtitle2" fontWeight={700} sx={{ flex: 1 }}>
          {t(RSC.VIEWER_INDEX_OPEN_BUTTON)}
        </Typography>
        <ViewerPopupRefreshButton onRefresh={model.load} busy={pending === 'load'} disabled={mode !== 'view'} />
        <ViewerPopupCloseButton onClose={closePopup} disabled={resetting && pending !== null} />
      </Box>
      {showList && entries.length > 0 && <Box component="nav" dir="ltr" aria-label={t(RSC.VIEWER_INDEX_SECTIONS_LABEL)}
        sx={{ display: 'flex', flexWrap: 'wrap', flexShrink: 0, columnGap: '1px', rowGap: 0.25,
          px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider' }}>
        {[...indexJumpLabels].map((label) => {
          const targetId = `${sectionId}-${label}`;
          const enabled = grouped.groups.has(label);
          return <Button key={label} size="small" variant="outlined" disabled={!enabled}
            aria-controls={enabled ? targetId : undefined} onClick={() => jumpToSection(targetId)}
            sx={{ fontSize: '8px', lineHeight: 1, textTransform: 'none', minWidth: 0, width: 18, height: 18, p: 0 }}>
            {label}
          </Button>;
        })}
      </Box>}
      {pending === 'save' && <LinearProgress aria-label={t('save')} />}
      <Box ref={body} aria-busy={pending !== null} sx={{ p: 1.5, flex: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain' }}>
        {error && error !== 'offset' && <DismissibleAlert severity="error" sx={{ mb: 1 }}
          action={error === 'load' ? <Button color="inherit" onClick={() => void model.load()}>{t('retry')}</Button> : undefined}>
          {t(resetting && error === 'save' ? RSC.VIEWER_INDEX_RESET_ALERT : messages[error], { count: BOOK_INDEX_MAX_ENTRIES })}
        </DismissibleAlert>}
        {pending === 'load' && <Box role="status" aria-label={t('loading')} sx={{ display: 'grid', placeItems: 'center', py: 4 }}><CircularProgress size={24} /></Box>}
        {resetting && <Alert severity="warning">{t(RSC.VIEWER_INDEX_RESET_MESSAGE)}</Alert>}
        {importing && <TextField fullWidth multiline autoFocus minRows={6} maxRows={15} value={rawText}
          label={t(RSC.VIEWER_INDEX_OCR_LABEL)} helperText={t(RSC.VIEWER_INDEX_OCR_MESSAGE)} onChange={(event) => model.setRawText(event.target.value)}
          inputProps={{ maxLength: INDEX_OCR_TEXT_LIMIT, dir: 'auto' }} />}
        {editing && <TextField size="small" fullWidth value={model.firstPdfPage} label={t(RSC.VIEWER_INDEX_OFFSET_LABEL)}
          error={firstPdfPage === null} disabled={pending === 'save'} onChange={(event) => model.setFirstPdfPage(event.target.value)}
          helperText={firstPdfPage === null ? <DismissibleAlert compact>{t(RSC.VIEWER_INDEX_OFFSET_ALERT, { total: pageCount })}</DismissibleAlert> : t(RSC.VIEWER_INDEX_OFFSET_MESSAGE)}
          inputProps={{ inputMode: 'numeric', maxLength: 6, dir: 'ltr' }} sx={{ mb: 1.5 }} />}
        {review.length > 0 && (editing || importing) && <Box component="details" sx={{ mb: 1.5, color: 'warning.main' }}>
          <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>{t(RSC.VIEWER_INDEX_REVIEW_MESSAGE, { count: review.length })}</Typography>
          <Box component="pre" dir="auto" sx={{ m: 0, p: 1, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'text.primary' }}>
            {review.join('\n')}
          </Box>
        </Box>}
        {editing && entry && <Box component="form" onSubmit={(event) => { event.preventDefault(); model.applyEntry(); }} sx={{ mb: 2 }}>
          <Stack spacing={1}>
            <TextField size="small" autoFocus required label={t(RSC.VIEWER_INDEX_TERM_LABEL)} value={entry.term}
              inputProps={{ maxLength: BOOK_INDEX_MAX_TERM_LENGTH, dir: 'auto' }} onChange={(event) => model.setEntry('term', event.target.value)} />
            <TextField size="small" required label={t(RSC.VIEWER_INDEX_PAGES_LABEL)} value={entry.pages}
              inputProps={{ dir: 'ltr' }} onChange={(event) => model.setEntry('pages', event.target.value)} />
            <Stack direction="row" gap={0.5} sx={{ flexWrap: 'wrap' }}>
              {entry.previous && <Button type="button" size="small" color="error" onClick={model.removeEntry}>{t('delete')}</Button>}
              <Button type="button" size="small" onClick={model.closeEntry} sx={{ marginInlineStart: 'auto' }}>{t('cancel')}</Button>
              <Button type="submit" size="small" variant="outlined">{t(RSC.VIEWER_INDEX_APPLY_BUTTON)}</Button>
            </Stack>
          </Stack>
        </Box>}
        {showList && <>
          {(editing || entries.length > 0) && <TextField size="small" fullWidth label={t(RSC.VIEWER_INDEX_SEARCH_LABEL)}
            value={filter} onChange={(event) => model.setFilter(event.target.value)} inputProps={{ dir: 'auto' }} />}
          <BookIndexList grouped={grouped} hasEntries={entries.length > 0} sectionId={sectionId}
            firstPdfPage={firstPdfPage} pageMap={firstPdfPage === savedIndex.firstPdfPage ? savedIndex.pageMap : undefined}
            pageCount={pageCount} disabled={Boolean(entry) || pending === 'save'} onPage={onPage}
            onEdit={editing ? model.openEntry : undefined} />
        </>}
      </Box>
      {(mode !== 'view' || available) && <Stack direction="row" gap={0.5} sx={{
        borderTop: 1, borderColor: 'divider', px: 1, py: 0.75, paddingInlineEnd: 3, flexWrap: 'wrap', justifyContent: 'flex-end',
      }}>
        {resetting ? <>
          <Button size="small" autoFocus disabled={pending !== null} onClick={model.cancel}>{t('cancel')}</Button>
          <Button size="small" variant="contained" color="error" disabled={pending !== null || error === 'conflict'}
            onClick={model.reset}>{t(RSC.VIEWER_INDEX_RESET_BUTTON)}</Button>
        </> : importing ? <>
          <Button size="small" onClick={model.backToEdit}>{t('cancel')}</Button>
          <Button size="small" variant="contained" disabled={!rawText.trim()} onClick={model.organize}>{t(RSC.VIEWER_INDEX_ORGANIZE_BUTTON)}</Button>
        </> : <>
          <Button size="small" disabled={Boolean(entry) || !available || error === 'conflict'} onClick={beginImport}>{t(RSC.VIEWER_INDEX_IMPORT_BUTTON)}</Button>
          {editing ? <>
            <Button size="small" disabled={Boolean(entry) || !available} onClick={() => model.openEntry()}>{t(RSC.VIEWER_INDEX_ADD_BUTTON)}</Button>
            <Button size="small" disabled={pending === 'save'} onClick={model.cancel}>{t('cancel')}</Button>
            <Button size="small" variant="contained" disabled={Boolean(entry) || !available || error === 'conflict' || firstPdfPage === null}
              onClick={() => void model.save(pageCount)}>{t('save')}</Button>
          </> : <>
            <Button size="small" variant="outlined" onClick={model.edit}>{t('edit')}</Button>
            {model.canReset && <Button size="small" color="error" onClick={model.confirmReset}>{t(RSC.VIEWER_INDEX_RESET_BUTTON)}</Button>}
          </>}
        </>}
      </Stack>}
      <ViewerPopupResizeHandle {...resizeHandleProps} />
    </Paper></ViewerPopupLayer>
  </Portal>;
}
