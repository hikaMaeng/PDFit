import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import { Box, Button, CircularProgress, FormControlLabel, IconButton, Paper, Portal, Radio, Typography } from '@mui/material';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import TranslateIcon from '@mui/icons-material/Translate';
import { TRANSLATION_LANGUAGE_NAMES, TRANSLATION_RESULT_LIMIT, TRANSLATION_TEXT_LIMIT, isTranslationLanguage,
  type TranslationError, type TranslationLanguages } from '../../../common/protocol/page-translation/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { ViewerPopupLayer, useViewerPopupGeometry, viewerPopupBookKey } from '../../hooks/useViewerPopupGeometry.js';
import { pageTranslationModel } from '../../model/page-translation/index.js';
import type { TranslationPageModel } from '../../model/page-translation/page.js';
import { BookCommentMarkdown } from '../book-comments/BookCommentMarkdown.js';
import { ToolbarButton } from '../ViewerToolbar/index.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupText } from '../viewer-popup/ViewerPopupText.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { RSC } from '../resource.js';
import { TRANSLATION as R } from './resource.js';

type Target = NonNullable<typeof pageTranslationModel.target>;
type BookLanguages = Target['session']['languages'];
const defaultRect = () => ({ x: 24, y: 84, width: 680, height: 550 });
const languages = Object.keys(TRANSLATION_LANGUAGE_NAMES).filter(isTranslationLanguage);
const errorMessages = {
  ocr_required: R.VIEWER_TRANSLATION_OCR_ALERT, model_missing: R.VIEWER_TRANSLATION_MODEL_ALERT,
  input_too_long: R.VIEWER_TRANSLATION_LENGTH_ALERT, busy: R.VIEWER_TRANSLATION_BUSY_ALERT,
  page_changed: R.VIEWER_TRANSLATION_CHANGED_ALERT, failed: R.VIEWER_TRANSLATION_FAILED_ALERT,
} satisfies Record<TranslationError, R>;

export function PageTranslationButton({ onOpen, disabled }: { onOpen: () => void; disabled: boolean }) {
  const { t } = usePdfitI18n();
  return <ToolbarButton icon={<TranslateIcon />} caption={t(R.VIEWER_TRANSLATION_CAPTION_TEXT)} label={t(R.VIEWER_TRANSLATION_TITLE_TEXT)}
    data-testid="page-translation-open" aria-haspopup="dialog" onClick={onOpen} disabled={disabled} />;
}

// See apps/pdfit/docs/usage.md#page-translation.
export const PageTranslationDialog = memo(function PageTranslationDialog({ folder, filename, pageCount, revision, onPage }: {
  folder: string; filename: string; pageCount: number; revision?: string | null; onPage: (page: number) => void;
}) {
  useSyncExternalStore(pageTranslationModel.subscribe, pageTranslationModel.getVersion, pageTranslationModel.getVersion);
  useEffect(() => {
    pageTranslationModel.updateDocument({ folder, filename }, revision, undefined, pageCount || undefined);
  }, [folder, filename, pageCount, revision]);
  const { target } = pageTranslationModel;
  if (!target || target.session.book.folder !== folder || target.session.book.filename !== filename) return null;
  const bookKey = viewerPopupBookKey({ folder, filename });
  return <TranslationPopup key={bookKey} bookKey={bookKey} target={target} onPage={onPage} />;
});

function TranslationPopup({ bookKey, target, onPage }: { bookKey: string; target: Target; onPage: (page: number) => void }) {
  const { t, language } = usePdfitI18n();
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind: 'translation', bookKey, defaultRect, minWidth: 435, minHeight: 280, open: true,
  });
  const header = useRef<HTMLElement>(null);
  const { session, page } = target;
  const number = page.target.page;
  const rtl = language === 'ar';
  useEffect(() => { header.current?.focus(); }, []);
  useEffect(() => {
    let refreshTimer: number | undefined;
    const refresh = () => {
      if (document.visibilityState !== 'visible' || refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        pageTranslationModel.refresh(session.book, page.target.page);
      }, 0);
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(refreshTimer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [page, session]);
  const close = () => {
    pageTranslationModel.close();
    document.querySelector<HTMLButtonElement>('[data-testid="page-translation-open"]')?.focus();
  };

  return <Portal><ViewerPopupLayer id={layerId}><Paper ref={popupRef} role="dialog" aria-modal={false} aria-label={t(R.VIEWER_TRANSLATION_TITLE_TEXT)}
    data-testid="page-translation-dialog" elevation={16} sx={{
      position: 'fixed', left: rect.x, top: rect.y, width: rect.width, height: rect.height, boxSizing: 'border-box',
      display: 'flex', flexDirection: 'column',
      border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden', bgcolor: 'background.paper', backgroundImage: 'none',
    }} onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) close();
    }}>
    <Box component="header" ref={header} {...viewerPopupTitleBarProps(moveHandleProps, t(R.VIEWER_TRANSLATION_MOVE_LABEL))} dir="ltr" sx={{
      ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: .5,
      pl: 1, pr: VIEWER_POPUP_CLOSE_INSET, py: .75, borderBottom: 1, borderColor: 'divider',
    }}>
      <DragIndicatorIcon fontSize="small" color="action" />
      <Typography component="h2" variant="subtitle1" fontWeight={700} dir="auto" noWrap sx={{ minWidth: 0, maxWidth: '34%' }}>
        {t(R.VIEWER_TRANSLATION_TITLE_TEXT)}
      </Typography>
      <LanguageSelectors model={session.languages} />
      <Box sx={{ display: 'flex', alignItems: 'center', ml: 'auto', gap: .25, whiteSpace: 'nowrap' }}>
        <Typography variant="body2" component="span" color="text.secondary" aria-live="polite" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {t(RSC.VIEWER_OCR_PAGE_TEXT, { page: number })}
        </Typography>
        <Button size="small" aria-label={t(RSC.VIEWER_OCR_GO_TO_PAGE_BUTTON, { page: number })} onClick={() => onPage(number)} sx={{ minWidth: 0 }}>
          {t('move')}
        </Button>
        <Box dir={rtl ? 'rtl' : 'ltr'} sx={{ display: 'flex' }}>
          <IconButton size="small" aria-label={t('previousPage')} disabled={number <= 1} onClick={() => pageTranslationModel.move(-1)}>
            {rtl ? <NavigateNextIcon /> : <NavigateBeforeIcon />}
          </IconButton>
          <IconButton size="small" aria-label={t('nextPage')} disabled={number >= session.pageCount} onClick={() => pageTranslationModel.move(1)}>
            {rtl ? <NavigateBeforeIcon /> : <NavigateNextIcon />}
          </IconButton>
        </Box>
        <TranslationRefresh page={page} />
        <ViewerPopupCloseButton onClose={close} />
      </Box>
    </Box>
    <TranslationBody key={number} bookKey={bookKey} page={page} preferences={session.languages} />
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper></ViewerPopupLayer></Portal>;
}

function TranslationRefresh({ page }: { page: TranslationPageModel }) {
  const refreshing = useSyncExternalStore(page.subscribe, page.getRefreshing, page.getRefreshing);
  return <ViewerPopupRefreshButton busy={refreshing}
    onRefresh={() => pageTranslationModel.refresh(page.target, page.target.page)} />;
}

const LanguageSelectors = memo(function LanguageSelectors({ model }: { model: BookLanguages }) {
  const { language, t } = usePdfitI18n();
  const names = useMemo(() => new Intl.DisplayNames([language], { type: 'language', languageDisplay: 'standard' }), [language]);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  return <Box sx={{ display: 'flex', gap: .5, minWidth: 0 }}>
    {(['source', 'target'] as const).map((field) => {
      const label = t(field === 'source' ? R.VIEWER_TRANSLATION_SOURCE_LABEL : R.VIEWER_TRANSLATION_TARGET_LABEL);
      return <Box component="select" key={field} aria-label={label} title={label} dir="auto" disabled={!model.ready}
        value={model.value[field]} onChange={(event) => {
          const code = event.target.value;
          if (isTranslationLanguage(code)) model.change({ field, language: code });
        }} sx={{
          width: { xs: 86, sm: 100 }, minWidth: 0, height: 30, px: .25, cursor: 'pointer', font: 'inherit', fontSize: '.8125rem',
          color: 'text.primary', bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 1,
        }}>
        {languages.map((code) => <option key={code} value={code}>{names.of(code === 'zh' ? 'zh-Hans' : code)}</option>)}
      </Box>;
    })}
  </Box>;
});

function SourceOption({ name, label, checked, disabled, onSelect }: {
  name: string; label: string; checked: boolean; disabled: boolean; onSelect: () => void;
}) {
  return <FormControlLabel disabled={disabled} label={label} control={<Radio name={name} size="small" checked={checked} onChange={onSelect}
    sx={{ p: .5, marginInlineEnd: .25 }} />} sx={{ m: 0, whiteSpace: 'nowrap', '& .MuiFormControlLabel-label': { fontSize: '.8125rem' } }} />;
}

const textareaSx = {
  display: 'block', width: '100%', boxSizing: 'border-box', p: 1, resize: 'vertical',
  font: 'inherit', fontSize: '.875rem', color: 'text.primary', bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 1,
} as const;

const resultEditErrors = {
  busy: R.VIEWER_TRANSLATION_BUSY_ALERT, result_changed: R.VIEWER_TRANSLATION_CONFLICT_ALERT,
  page_changed: R.VIEWER_TRANSLATION_CHANGED_ALERT, failed: R.VIEWER_TRANSLATION_SAVE_ALERT,
} satisfies Record<NonNullable<TranslationPageModel['resultError']>, R>;

const TranslationBody = memo(function TranslationBody({ bookKey, page, preferences }: { bookKey: string; page: TranslationPageModel; preferences: BookLanguages }) {
  const { t, language } = usePdfitI18n();
  const radioName = useId();
  useSyncExternalStore(page.subscribe, page.getBodyVersion, page.getBodyVersion);
  const readCanTranslate = () => page.canTranslate;
  const readCanSave = () => page.canSaveResult;
  const canTranslate = useSyncExternalStore(page.subscribe, readCanTranslate, readCanTranslate);
  const canSaveResult = useSyncExternalStore(page.subscribe, readCanSave, readCanSave);
  useSyncExternalStore(preferences.subscribe, preferences.getVersion, preferences.getVersion);
  const ocrReady = page.ocr === 'ready';
  const scanBusy = page.ocr === 'checking' || page.ocr === 'scanning';
  const error = page.error === 'ocr_required' && page.mode === 'manual' ? null : page.error;
  return <Box dir={language === 'ar' ? 'rtl' : 'ltr'} sx={{ flex: 1, minHeight: 0, p: 2, overflow: 'auto', overscrollBehavior: 'contain' }}>
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Box role="radiogroup" aria-label={t(R.VIEWER_TRANSLATION_INPUT_LABEL)} sx={{
          display: 'flex', alignItems: 'center', gap: 1, paddingInlineEnd: 1,
          borderInlineEnd: '1px solid', borderColor: 'divider',
        }}>
          <SourceOption name={radioName} label={t(R.VIEWER_TRANSLATION_OCR_TEXT)} checked={page.mode === 'ocr'} disabled={!page.loaded} onSelect={() => page.setMode('ocr')} />
          <SourceOption name={radioName} label={t(R.VIEWER_TRANSLATION_MANUAL_TEXT)} checked={page.mode === 'manual'} disabled={!page.loaded} onSelect={() => page.setMode('manual')} />
        </Box>
        {!ocrReady && <Button size="small" disabled={scanBusy || !page.loaded}
          onClick={page.scanOcr}>{t(R.VIEWER_TRANSLATION_SCAN_BUTTON)}</Button>}
        <Button size="small" variant="contained" disabled={!canTranslate || !preferences.ready}
          onClick={() => void page.translate(preferences.value)}>{t(R.VIEWER_TRANSLATION_SUBMIT_BUTTON)}</Button>
      </Box>
      <Box sx={{ display: 'flex', gap: .5, flexShrink: 0, marginInlineStart: 'auto' }}>
        {page.resultEdit ? <>
          <Button size="small" variant="contained" disabled={!canSaveResult} aria-busy={page.resultSaving}
            onClick={() => void page.saveResultEdit()}>{t(R.VIEWER_TRANSLATION_DONE_BUTTON)}</Button>
          <Button size="small" disabled={page.resultSaving} onClick={page.cancelResultEdit}>{t('cancel')}</Button>
        </> : <Button size="small" startIcon={<EditOutlinedIcon />} disabled={!page.canEditResult}
          onClick={page.beginResultEdit}>{t(R.VIEWER_TRANSLATION_EDIT_BUTTON)}</Button>}
      </Box>
    </Box>
    {page.mode === 'manual' && <OriginalEditor page={page} readOnly={!page.loaded} />}
    {(page.loading || page.ocr === 'scanning' || page.phase) && <Box role="status" sx={{ mt: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
      <CircularProgress size={14} />
      <Typography variant="body2">{t(page.phase === 'queued' ? R.VIEWER_TRANSLATION_QUEUED_STATUS : page.phase ? R.VIEWER_TRANSLATION_RUNNING_STATUS
        : page.ocr === 'scanning' ? R.VIEWER_TRANSLATION_SCANNING_STATUS : 'loading')}</Typography>
    </Box>}
    {!page.loading && page.loadFailed && <DismissibleAlert severity="warning" sx={{ mt: 1 }} action={<Button color="inherit" onClick={() => void page.load()}>{t('retry')}</Button>}>
      {t(R.VIEWER_TRANSLATION_LOAD_ALERT)}
    </DismissibleAlert>}
    {preferences.failed && <DismissibleAlert severity="warning" sx={{ mt: 1 }}>{t(R.VIEWER_TRANSLATION_PREFERENCES_ALERT)}</DismissibleAlert>}
    {(error || page.ocr === 'failed' && page.mode === 'ocr') && <DismissibleAlert severity="warning" sx={{ mt: 1 }}>
      {t(error ? errorMessages[error] : R.VIEWER_TRANSLATION_OCR_ALERT)}
    </DismissibleAlert>}
    {page.resultEdit ? <Box sx={{ mt: 1.5, pt: 1.25, borderTop: 1, borderColor: 'divider' }}>
      {page.resultError && <DismissibleAlert severity="warning" sx={{ mb: 1 }}>{t(resultEditErrors[page.resultError])}</DismissibleAlert>}
      <ResultEditor page={page} readOnly={page.resultSaving} />
    </Box> : <TranslationResult bookKey={bookKey} output={page.output} />}
  </Box>;
});

const OriginalEditor = memo(function OriginalEditor({ page, readOnly }: { page: TranslationPageModel; readOnly: boolean }) {
  const { t } = usePdfitI18n();
  const draft = useSyncExternalStore(page.subscribe, page.getDraft, page.getDraft);
  return <Box component="textarea" aria-label={t(R.VIEWER_TRANSLATION_ORIGINAL_LABEL)} dir="auto"
    value={draft} maxLength={TRANSLATION_TEXT_LIMIT} readOnly={readOnly} onChange={(event) => page.setDraft(event.target.value)}
    sx={{ ...textareaSx, mt: 1.25, minHeight: 90 }} />;
});

const ResultEditor = memo(function ResultEditor({ page, readOnly }: { page: TranslationPageModel; readOnly: boolean }) {
  const { t } = usePdfitI18n();
  const markdown = useSyncExternalStore(page.subscribe, page.getResultMarkdown, page.getResultMarkdown);
  return <Box component="textarea" aria-label={t(R.VIEWER_TRANSLATION_RESULT_LABEL)} dir="auto" autoFocus
    value={markdown ?? ''} maxLength={TRANSLATION_RESULT_LIMIT} readOnly={readOnly}
    onChange={(event) => page.setResultMarkdown(event.target.value)} sx={{ ...textareaSx, minHeight: 200 }} />;
});

const TranslationResult = memo(function TranslationResult({ bookKey, output }: { bookKey: string; output: TranslationPageModel['output'] }) {
  useSyncExternalStore(output.subscribe, output.getVersion, output.getVersion);
  const markdown = output.partial || output.saved?.markdown;
  const language: TranslationLanguages['target'] | undefined = output.partial ? output.targetLanguage : output.saved?.languages.target;
  return markdown ? <Box data-testid="page-translation-result" sx={{ mt: 1.5, pt: .25, borderTop: 1, borderColor: 'divider' }}>
    <ViewerPopupText kind="translation" bookKey={bookKey} dir="auto" lang={language}>
      <BookCommentMarkdown body={markdown} renderImages={false} />
    </ViewerPopupText>
  </Box> : null;
});
