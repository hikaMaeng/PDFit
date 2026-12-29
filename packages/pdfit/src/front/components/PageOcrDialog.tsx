import { DismissibleAlert } from './DismissibleAlert.js';
import React, { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Box, Button, CircularProgress, Divider, IconButton, Tab, Tabs, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import LinkOutlinedIcon from '@mui/icons-material/LinkOutlined';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { OcrUnreachableError } from '../api/ocr.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { pageSummaryModel } from '../model/pageSummary.js';
import { PageTranslationPanel, PageTranslationRefresh } from './page-translation/index.js';
import { TRANSLATION } from './page-translation/resource.js';
import { PageSummaryPanel, SummaryActions } from './PageSummaryPanel.js';
import { pageSpeechScriptModel } from '../model/pageSpeechScript.js';
import { viewerPopupBookKey } from '../model/viewerPopupGeometry.js';
import { ViewerPopupFrame } from './viewer-popup/ViewerPopupFrame.js';
import { ViewerPopupRefreshButton } from './viewer-popup/ViewerPopupRefreshButton.js';
import { RSC } from './resource.js';
import { OcrTextActions, OcrTextContent, type OcrPanelState } from './OcrTextPanel.js';
import { PageSpeechAlert, PageSpeechButton, PageSpeechProgress, PageSpeechSettings } from './PageSpeechControls.js';
import { PageSpeechProgressBoxes, PageSpeechScriptPanel } from './PageSpeechScriptPanel.js';
import { BookCommentMarkdown } from './book-comments/BookCommentMarkdown.js';

// See docs/usage.md#page-text-popup.
const PageOcrDialog = memo(function PageOcrDialog({ folder, filename, viewerPage, translationEnabled, onPage }: {
  folder: string; filename: string; viewerPage: number; translationEnabled?: boolean; onPage: (page: number) => void;
}) {
  useSyncExternalStore(pageOcrModel.subscribe, pageOcrModel.getPanelVersion, pageOcrModel.getPanelVersion);
  const { target } = pageOcrModel;
  if (!target || target.folder !== folder || target.filename !== filename) return null;
  const bookKey = viewerPopupBookKey({ folder, filename });
  return <PageOcrOpening key={bookKey} checking={pageOcrModel.tab === 'ocr' && pageOcrModel.state.status === 'checking'}>
    <PageOcrPopup bookKey={bookKey} page={target.page} pageCount={target.pageCount}
      viewerPage={viewerPage} translationEnabled={translationEnabled} onPage={onPage} />
  </PageOcrOpening>;
});
export default PageOcrDialog;

// Skip a transient first mount. Refreshing or moving within an open popup must keep focus and geometry.
function PageOcrOpening({ checking, children }: { checking: boolean; children: React.ReactElement }) {
  const [shown, setShown] = useState(!checking);
  useLayoutEffect(() => {
    if (shown) return;
    if (!checking) { setShown(true); return; }
    const timer = window.setTimeout(() => setShown(true), 80);
    return () => window.clearTimeout(timer);
  }, [checking, shown]);
  return shown || !checking ? children : null;
}

const defaultRect = () => ({ x: 24, y: 84, width: 680, height: 550 });
const minWidth = 340;
const renderMarkdown = (text: string) => <BookCommentMarkdown body={text} wrapCodeBlocks />;

function PageOcrPopup({ bookKey, page, pageCount, viewerPage, translationEnabled, onPage }: {
  bookKey: string; page: number; pageCount: number; viewerPage: number; translationEnabled?: boolean; onPage: (page: number) => void;
}) {
  const speechLocked = useSyncExternalStore(pageSpeechScriptModel.subscribe, pageSpeechScriptModel.getLocked, pageSpeechScriptModel.getLocked);
  const { t, language } = usePdfitI18n();
  useSyncExternalStore(pageSummaryModel.subscribe, pageSummaryModel.getPanelVersion, pageSummaryModel.getPanelVersion);
  const { state, autoFollow, continuingSpeech, tab } = pageOcrModel;
  const summary = tab === 'summary';
  const savingSummary = pageSummaryModel.pending === 'saving';
  const translating = tab === 'translation';
  const titleId = `page-${tab}-dialog-title`;
  const scrollRef = useRef<HTMLDivElement>(null);
  const editor = state.status === 'editing' ? state : null;
  const editing = editor !== null;
  const confirming = state.status === 'ready' && state.deletePrompt;
  const deleting = state.status === 'ready' && state.deleting;
  const markingBlank = state.status === 'marking-blank';
  const blocked = editing || confirming || markingBlank || speechLocked || pageSummaryModel.locked;
  const isBlank = state.status === 'ready' && state.result.source === 'blank';
  const canMarkBlank = (state.status === 'failed' && state.during === 'scan') ||
    (state.status === 'ready' && state.result.source === 'none');
  const markError = 'markError' in state && state.markError;
  const canEdit = !blocked && state.status === 'ready' && !!state.result.revision;
  useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [page, editing, tab, pageSummaryModel.locked]);
  const close = () => {
    if (savingSummary || editor?.saving || deleting || markingBlank) return;
    pageOcrModel.close();
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="page-ocr-open"]');
    trigger?.focus();
  };

  const rtl = language === 'ar';
  const jumpLabel = t(RSC.VIEWER_OCR_GO_TO_PAGE_BUTTON, { page });
  const followLabel = t(RSC.VIEWER_OCR_FOLLOW_BUTTON);
  const editLabel = t('edit');
  const deleteLabel = t(RSC.VIEWER_OCR_DELETE_BUTTON);
  const reason = state.status === 'failed'
    ? state.error instanceof OcrUnreachableError ? t('ocrUnreachable') : String(state.error instanceof Error ? state.error.message : state.error)
    : '';
  const panel = useMemo<OcrPanelState | undefined>(() => {
    if (state.status === 'pending') return state;
    if (state.status === 'failed' && state.during === 'scan') return { status: 'failed', error: reason };
    if (state.status === 'ready') {
      const { source, text } = state.result;
      if (source === 'none') return { status: 'unavailable' };
      if (source !== 'blank') return { status: 'done', text, source };
    }
  }, [state, reason]);
  const showSpeech = summary ? pageSummaryModel.playable : continuingSpeech || (state.status === 'ready' && panel?.status === 'done'
    && state.result.revision && panel.text.trim());

  return <ViewerPopupFrame kind="ocr" bookKey={bookKey} testId="page-ocr-dialog" labelledBy={titleId}
    moveLabel={t(RSC.VIEWER_OCR_MOVE_LABEL)} defaultRect={defaultRect} minWidth={minWidth} minHeight={280}
    // Leaving the editor returns focus to the title bar.
    focusKey={editing} closeDisabled={savingSummary || editor?.saving || deleting || markingBlank} onClose={close}
    sx={{ containerType: 'inline-size', containerName: 'page-ocr' }}
    headerSx={{
      gap: .25, pl: .5,
      '@container page-ocr (max-width: 579px)': { flexWrap: 'wrap', '& .MuiTabs-root': { flexBasis: 'calc(100% - 36px)' } },
      '@container page-ocr (max-width: 370px)': { gap: 0, '& .MuiIconButton-root': { p: .25 } },
    }}
    // The buttons wrap one by one in a narrow popup.
    actionsSx={{ display: 'contents' }}
    heading={<Tabs value={tab} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile onChange={(_, next) => pageOcrModel.selectTab(next)}
        sx={{ flex: 1, minWidth: 0, minHeight: 32, '& .MuiTab-root': {
          minWidth: 0, minHeight: 32, px: 1, py: .5, fontSize: '1rem', fontWeight: 700, textTransform: 'none',
          color: 'text.secondary', '&.Mui-selected': { color: 'text.primary', bgcolor: 'action.selected', borderRadius: '5px 5px 0 0' },
        } }}>
        <Tab value="ocr" id="page-ocr-dialog-title" aria-controls="page-text-panel" disabled={blocked && tab !== 'ocr'}
          label={t(RSC.VIEWER_OCR_TITLE)} />
        <Tab value="summary" id="page-summary-dialog-title" aria-controls="page-text-panel" disabled={blocked && !summary}
          label={t(RSC.VIEWER_SUMMARY_TITLE_TEXT)} />
        {translationEnabled && <Tab value="translation" id="page-translation-dialog-title" aria-controls="page-text-panel"
          disabled={blocked && !translating} label={t(TRANSLATION.VIEWER_TRANSLATION_TITLE_TEXT)} />}
      </Tabs>}
    actions={<>
      {!translating && <>
        {summary ? <SummaryActions /> : <>
          <OcrTextActions key={page} testId="page-ocr" state={panel ?? { status: 'pending' }} iconOnly />
          <IconButton size="small" aria-label={editLabel} title={editLabel} disabled={!canEdit} onClick={pageOcrModel.edit}>
            <EditOutlinedIcon fontSize="small" />
          </IconButton>
          <IconButton size="small" aria-label={deleteLabel} title={deleteLabel} disabled={!canEdit} onClick={pageOcrModel.confirmDelete}>
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>
        </>}
        <Divider orientation="vertical" flexItem sx={{ my: .5, mx: .25 }} />
        <IconButton size="small" color={autoFollow ? 'primary' : 'default'} aria-pressed={autoFollow} disabled={blocked}
          aria-label={followLabel} title={followLabel} data-testid="page-ocr-auto-follow"
          sx={{ bgcolor: autoFollow ? 'action.selected' : undefined }} onClick={() => pageOcrModel.toggleAutoFollow(viewerPage)}>
          <LinkOutlinedIcon fontSize="small" />
        </IconButton>
      </>}
      <Box dir={rtl ? 'rtl' : 'ltr'} sx={{ display: 'flex', flexShrink: 0, alignItems: 'center' }}>
        <IconButton size="small" aria-label={t('previousPage')} title={t('previousPage')} disabled={blocked || page <= 1} onClick={() => pageOcrModel.move(-1)}>
          {rtl ? <NavigateNextIcon fontSize="small" /> : <NavigateBeforeIcon fontSize="small" />}
        </IconButton>
        <Button size="small" aria-label={jumpLabel} title={jumpLabel} aria-live="polite" disabled={blocked} onClick={() => onPage(page)}
          sx={{ minWidth: 0, px: .25, textTransform: 'none', fontVariantNumeric: 'tabular-nums' }}>
          {t(RSC.VIEWER_OCR_PAGE_TEXT, { page })}
        </Button>
        <IconButton size="small" aria-label={t('nextPage')} title={t('nextPage')} disabled={blocked || page >= pageCount} onClick={() => pageOcrModel.move(1)}>
          {rtl ? <NavigateBeforeIcon fontSize="small" /> : <NavigateNextIcon fontSize="small" />}
        </IconButton>
      </Box>
      {translating ? <PageTranslationRefresh /> : <ViewerPopupRefreshButton onRefresh={pageOcrModel.checkPage} disabled={blocked || state.status === 'pending'} busy={summary ? !!pageSummaryModel.pending : state.status === 'checking'} />}
    </>}>
    <Box id="page-text-panel" role="tabpanel" aria-labelledby={titleId} ref={scrollRef} data-testid="page-ocr-scroll" sx={{
      display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, p: 2,
      overflow: 'auto', overscrollBehavior: 'contain',
    }}>
      {translating ? <PageTranslationPanel bookKey={bookKey} /> : summary ? <PageSummaryPanel bookKey={bookKey} /> : <>
        {state.status === 'checking' ? (
          <Box role="status" sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <CircularProgress size={16} />
            <Typography variant="body2">{t(RSC.VIEWER_OCR_CHECKING_STATUS)}</Typography>
          </Box>
        ) : null}
        {markingBlank ? <Typography role="status" variant="body2">{t('saving')}</Typography> : null}
        {markError ? <DismissibleAlert severity="warning">{t(RSC.VIEWER_OCR_MARK_NO_RESULT_ALERT)}</DismissibleAlert> : null}
        {isBlank ? <Typography role="status" variant="body2" color="text.secondary" data-testid="page-ocr-empty">
          {t(RSC.VIEWER_OCR_NO_RESULT_STATUS)}
        </Typography> : null}
        {state.status === 'unscanned' ? (
          <Box sx={{ display: 'grid', gap: 1, justifyItems: 'start' }}>
            <Typography role="status" variant="body2" color="text.secondary">{t(RSC.VIEWER_OCR_UNSCANNED_STATUS)}</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              <Button variant="outlined" onClick={pageOcrModel.scanPage}>{t(RSC.VIEWER_OCR_SCAN_BUTTON)}</Button>
              <Button variant="outlined" disabled={blocked}
                onClick={() => void pageOcrModel.markBlank()}>{t(RSC.VIEWER_OCR_MARK_NO_RESULT_BUTTON)}</Button>
            </Box>
          </Box>
        ) : null}
        {state.status === 'failed' && state.during === 'lookup' ? (
          <DismissibleAlert severity="warning">{t('ocrFailed', { reason })}</DismissibleAlert>
        ) : null}
        {state.status === 'failed' && state.during === 'scan' ? <Button size="small" sx={{ alignSelf: 'flex-start' }}
          data-testid="page-ocr-retry" onClick={pageOcrModel.scanPage}>{t('ocrRetry')}</Button> : null}
        {state.status === 'ready' && state.deleteError ? <DismissibleAlert severity="warning" sx={{ mb: 1 }}>{t(RSC.VIEWER_OCR_DELETE_ALERT)}</DismissibleAlert> : null}
        {confirming ? <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: .5, mb: 1 }}>
          <Typography variant="body2" sx={{ flex: 1 }}>{t(RSC.VIEWER_OCR_DELETE_MESSAGE)}</Typography>
          <Button size="small" disabled={deleting} onClick={pageOcrModel.cancelDelete}>{t('cancel')}</Button>
          <Button size="small" color="error" disabled={deleting} onClick={() => void pageOcrModel.delete()}>{t('delete')}</Button>
        </Box> : null}
        {panel ? <OcrTextContent testId="page-ocr" bookKey={bookKey} state={panel} maxHeight="none" renderText={renderMarkdown} labelledBy="page-ocr-dialog-title" /> : null}
        {canMarkBlank ? <Button size="small" sx={{ alignSelf: 'flex-start', mt: 1 }} disabled={blocked}
          onClick={() => void pageOcrModel.markBlank()}>{t(RSC.VIEWER_OCR_MARK_NO_RESULT_BUTTON)}</Button> : null}
        {editing && <OcrEditor />}
        {state.status === 'ready' && showSpeech && !confirming ? <PageSpeechScriptPanel /> : null}
      </>}
      {!translating && <PageSpeechAlert />}
    </Box>
    {!translating && <Box component="footer" dir="ltr" sx={{ display: 'flex', flexShrink: 0, alignItems: 'center', minHeight: 36,
      pl: 1, pr: 3, py: .25, columnGap: .5, borderTop: 1, borderColor: 'divider',
      '@container page-ocr (max-width: 460px)': { flexWrap: 'wrap' } }}>
      {showSpeech && !confirming ? <>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: .5, minWidth: 0, flex: 1,
          '@container page-ocr (max-width: 460px)': { flexBasis: '100%' } }}>
          <PageSpeechButton following={continuingSpeech} onPage={onPage} />
          {(summary || state.status === 'ready') && <PageSpeechProgressBoxes summary={summary} onPage={onPage} />}
          <PageSpeechProgress summary={summary} />
        </Box>
        <PageSpeechSettings />
      </> : null}
    </Box>}
  </ViewerPopupFrame>;
}

const OcrEditor = memo(function OcrEditor() {
  const { t } = usePdfitI18n();
  useSyncExternalStore(pageOcrModel.subscribe, pageOcrModel.getVersion, pageOcrModel.getVersion);
  const editor = pageOcrModel.state;
  if (editor.status !== 'editing') return null;
  return <>
    {editor.saveError && <DismissibleAlert severity="error" sx={{ mb: 1 }}>{t(editor.saveError === 'conflict' ? RSC.VIEWER_OCR_CONFLICT_ALERT : RSC.VIEWER_OCR_SAVE_ALERT)}</DismissibleAlert>}
    <Box component="textarea" autoFocus aria-label={t(RSC.VIEWER_OCR_EDITOR_LABEL)} dir="auto" spellCheck={false}
      value={editor.draft} readOnly={editor.saving} onChange={(event) => pageOcrModel.changeDraft(event.target.value)}
      sx={{
        boxSizing: 'border-box', flex: 1, width: '100%', minHeight: 72, p: 1.25, resize: 'none',
        font: 'inherit', fontSize: '.875rem', lineHeight: 1.6, color: 'text.primary', bgcolor: 'background.paper',
        border: 1, borderColor: 'divider', borderRadius: 1,
      }} />
    <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: .5, mt: 1 }}>
      {editor.result.source !== 'blank' ? <Button size="small" sx={{ mr: 'auto' }}
        disabled={editor.saving || editor.saveError === 'conflict'}
        onClick={() => void pageOcrModel.markBlank()}>{t(RSC.VIEWER_OCR_MARK_NO_RESULT_BUTTON)}</Button> : null}
      <Button size="small" disabled={editor.saving} onClick={pageOcrModel.cancelEdit}>{t('cancel')}</Button>
      <Button size="small" variant="contained" disabled={editor.saving || editor.saveError === 'conflict' || editor.draft === editor.result.text}
        onClick={() => void pageOcrModel.save()}>{t(editor.saving ? 'saving' : 'save')}</Button>
    </Box>
  </>;
});
