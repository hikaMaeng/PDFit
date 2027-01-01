import { PopupEditorActions } from './viewer-popup/Popup.js';
import { DismissibleAlert } from './DismissibleAlert.js';
import React, { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Box, Button, CircularProgress, IconButton, Tab, Tabs, Typography } from '@mui/material';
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
import { toolbarLabels } from './ViewerToolbar/resource.js';
import { PopupFontButtons } from './viewer-popup/ViewerPopupText.js';
import { PageScanOptions } from './PageScanOptions.js';
import { RSC } from './resource.js';
import { OcrTextActions, OcrTextContent, type OcrPanelState } from './OcrTextPanel.js';
import { PageSpeechAlert, PageSpeechButton, PageSpeechProgress, PageSpeechSettings } from './PageSpeechControls.js';
import { PageSpeechProgressBoxes, PageSpeechScriptPanel } from './PageSpeechScriptPanel.js';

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

function PageOcrPopup({ bookKey, page, pageCount, viewerPage, translationEnabled, onPage }: {
  bookKey: string; page: number; pageCount: number; viewerPage: number; translationEnabled?: boolean; onPage: (page: number) => void;
}) {
  const speechLocked = useSyncExternalStore(pageSpeechScriptModel.subscribe, pageSpeechScriptModel.getLocked, pageSpeechScriptModel.getLocked);
  const { t, language } = usePdfitI18n();
  useSyncExternalStore(pageSummaryModel.subscribe, pageSummaryModel.getPanelVersion, pageSummaryModel.getPanelVersion);
  const { state, autoFollow, continuingSpeech, tab } = pageOcrModel;
  const summary = tab === 'summary';
  const speech = tab === 'speech';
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
  const hasText = state.status === 'ready' && !!state.result.revision && !!state.result.text.trim();

  return <ViewerPopupFrame kind="ocr" bookKey={bookKey} testId="page-ocr-dialog" labelledBy="page-scan-title"
    moveLabel={t(RSC.VIEWER_OCR_MOVE_LABEL)} defaultRect={defaultRect} minWidth={minWidth} minHeight={280}
    // Leaving the editor returns focus to the title bar.
    focusKey={editing} closeDisabled={savingSummary || editor?.saving || deleting || markingBlank} onClose={close}
    sx={{ containerType: 'inline-size', containerName: 'page-ocr' }}
    headerSx={{ pl: 1.5, gap: .5,
      '@container page-ocr (max-width: 540px)': { flexWrap: 'wrap', '& .MuiTabs-root': { order: 3, flexBasis: '100%' } },
    }}
    heading={<>
      <Typography component="h2" id="page-scan-title" fontWeight={700} fontSize="1.125rem" lang="en" translate="no">
        {toolbarLabels.scan}
      </Typography>
      <Tabs value={tab} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile onChange={(_, next) => pageOcrModel.selectTab(next)}
        sx={{ flex: 1, minWidth: 0, minHeight: 32, '& .MuiTab-root': {
          minWidth: 0, minHeight: 32, px: 1, py: .5, fontSize: '.875rem', fontWeight: 600, textTransform: 'none',
          color: 'text.secondary', '&.Mui-selected': { color: 'text.primary', bgcolor: 'action.selected', borderRadius: '5px 5px 0 0' },
        } }}>
        <Tab value="ocr" id="page-ocr-dialog-title" aria-controls="page-text-panel" disabled={blocked && tab !== 'ocr'}
          label={t(RSC.VIEWER_OCR_TITLE)} />
        <Tab value="speech" id="page-speech-dialog-title" aria-controls="page-text-panel" disabled={blocked && !speech}
          label={t(RSC.VIEWER_SPEECH_TITLE)} />
        <Tab value="summary" id="page-summary-dialog-title" aria-controls="page-text-panel" disabled={blocked && !summary}
          label={t(RSC.VIEWER_SUMMARY_TITLE_TEXT)} />
        {translationEnabled && <Tab value="translation" id="page-translation-dialog-title" aria-controls="page-text-panel"
          disabled={blocked && !translating} label={t(TRANSLATION.VIEWER_TRANSLATION_TITLE_TEXT)} />}
      </Tabs>
    </>}
    actions={<>
      {!translating &&
        <IconButton size="small" color={autoFollow ? 'primary' : 'default'} aria-pressed={autoFollow} disabled={blocked}
          aria-label={followLabel} title={followLabel} data-testid="page-ocr-auto-follow"
          sx={{ bgcolor: autoFollow ? 'action.selected' : undefined }} onClick={() => pageOcrModel.toggleAutoFollow(viewerPage)}>
          <LinkOutlinedIcon fontSize="small" />
        </IconButton>}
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
    </>}>
    {speech && hasText && <SpeechToolbar following={continuingSpeech} onPage={onPage} />}
    {!speech && <Box dir="ltr" sx={{ display: 'flex', alignItems: 'center', gap: .25, flexShrink: 0, px: 1.25, pt: .75 }}>
      {translating ? <PageTranslationRefresh /> : <>
        {summary ? <SummaryActions /> : <>
          <OcrTextActions key={page} testId="page-ocr" state={panel ?? { status: 'pending' }} iconOnly />
          <IconButton size="small" aria-label={editLabel} title={editLabel} disabled={!canEdit} onClick={pageOcrModel.edit}>
            <EditOutlinedIcon fontSize="small" />
          </IconButton>
          <PopupFontButtons kind="ocr" bookKey={bookKey} />
        </>}
        <ViewerPopupRefreshButton onRefresh={pageOcrModel.checkPage} disabled={blocked || state.status === 'pending'}
          busy={summary ? !!pageSummaryModel.pending : state.status === 'checking'} />
        {!summary && <IconButton size="small" aria-label={deleteLabel} title={deleteLabel} disabled={!canEdit} onClick={pageOcrModel.confirmDelete}>
          <DeleteOutlineIcon fontSize="small" />
        </IconButton>}
      </>}
    </Box>}
    <Box data-popup-body="" id="page-text-panel" role="tabpanel" aria-labelledby={titleId} ref={scrollRef} data-testid="page-ocr-scroll" sx={{
      display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, px: 2, pb: 2, pt: 1,
      overflow: 'auto', overscrollBehavior: 'contain',
    }}>
      {translating ? <PageTranslationPanel bookKey={bookKey} /> : summary ? <PageSummaryPanel bookKey={bookKey} />
        : speech && hasText ? <PageSpeechScriptPanel /> : <>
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
        {state.status === 'unscanned' && (!speech ? <PageScanOptions configured={state.configured} /> :
          <Button sx={{ alignSelf: 'flex-start', textTransform: 'none' }} onClick={() => pageOcrModel.selectTab('ocr')}>
            {t(RSC.VIEWER_SPEECH_NEEDS_TEXT)}
          </Button>)}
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
        {panel ? <OcrTextContent testId="page-ocr" bookKey={bookKey} state={panel} maxHeight="none" labelledBy="page-ocr-dialog-title" /> : null}
        {canMarkBlank ? <Button size="small" sx={{ alignSelf: 'flex-start', mt: 1 }} disabled={blocked}
          onClick={() => void pageOcrModel.markBlank()}>{t(RSC.VIEWER_OCR_MARK_NO_RESULT_BUTTON)}</Button> : null}
        {editing && <OcrEditor />}
      </>}
      {speech && <PageSpeechAlert />}
    </Box>
  </ViewerPopupFrame>;
}

function SpeechToolbar({ following, onPage }: { following: boolean; onPage: (page: number) => void }) {
  useSyncExternalStore(pageSpeechScriptModel.subscribe, pageSpeechScriptModel.getPanelVersion, pageSpeechScriptModel.getPanelVersion);
  if (!pageSpeechScriptModel.value?.sentences?.length) return null;
  return <Box dir="ltr" data-testid="page-speech-toolbar" sx={{ display: 'flex', flexShrink: 0, alignItems: 'center',
      px: 1.5, py: .75, columnGap: .5, borderBottom: 1, borderColor: 'divider',
      '@container page-ocr (max-width: 460px)': { flexWrap: 'wrap' } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: .5, minWidth: 0, flex: 1,
        '@container page-ocr (max-width: 460px)': { flexBasis: '100%' } }}>
        <PageSpeechButton following={following} onPage={onPage} />
        <PageSpeechProgressBoxes onPage={onPage} />
        <PageSpeechProgress />
      </Box>
      <PageSpeechSettings />
    </Box>;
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
    <PopupEditorActions>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: .5, mt: 1 }}>
        {editor.result.source !== 'blank' ? <Button size="small" sx={{ mr: 'auto' }}
          disabled={editor.saving || editor.saveError === 'conflict'}
          onClick={() => void pageOcrModel.markBlank()}>{t(RSC.VIEWER_OCR_MARK_NO_RESULT_BUTTON)}</Button> : null}
        <Button size="small" disabled={editor.saving} onClick={pageOcrModel.cancelEdit}>{t('cancel')}</Button>
        <Button size="small" variant="contained" disabled={editor.saving || editor.saveError === 'conflict' || editor.draft === editor.result.text}
          onClick={() => void pageOcrModel.save()}>{t(editor.saving ? 'saving' : 'save')}</Button>
      </Box>
    </PopupEditorActions>
  </>;
});
