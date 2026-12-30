import { PopupDialog } from '../viewer-popup/Popup.js';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Box, Button, DialogContent, DialogTitle, Tab, Tabs, TextField } from '@mui/material';
import { BOOK_SEARCH_SCOPES, SEARCH_QUERY_MAX_LENGTH, type SearchBook } from '../../../common/protocol/search/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import BookCommentsDialog from '../book-comments/BookCommentsDialog.js';
import { bookCommentsModel } from '../book-comments/model.js';
import BookClipsDialog from '../clips/BookClipsDialog.js';
import { BookSearchResults, type SearchHit } from './BookSearchResults.js';
import { BOOK_SEARCH, type SearchTab } from './resource.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';

type Props = {
  id: string;
  book: SearchBook;
  pageCount: number;
  close: () => void;
  navigate: (page: number) => void;
  openOutline: () => void;
  initialQuery?: string;
  initialScope?: SearchTab;
  initialHit?: SearchHit;
  registerAssistantControl?: (control: { state(): Record<string, unknown>; refresh(): unknown }) => () => void;
};

export default function BookSearchDialog({ id, book, pageCount, close, navigate, openOutline, initialQuery = '', initialScope = 'outline', initialHit, registerAssistantControl }: Props) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const [tab, setTab] = useState<SearchTab>(initialScope);
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
  const [preview, setPreview] = useState<SearchHit | null>(null);
  const initialHitOpened = useRef(false);
  const [searching, setSearching] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const trimmed = input.trim();
  const activeQuery = !composing && query && query === trimmed ? query : '';
  const tabs: SearchTab[] = [...BOOK_SEARCH_SCOPES, 'semantic'];

  useEffect(() => registerAssistantControl?.({
    state: () => ({ query: input, scope: tab, searching }),
    refresh: () => {
      if (!activeQuery) throw new Error('Enter a search query before refreshing.');
      setRefreshVersion(version => version + 1);
      return { query: input, scope: tab, refreshRequested: true };
    },
  }), [registerAssistantControl, input, tab, searching, activeQuery]);

  useEffect(() => {
    if (composing) return;
    const timer = window.setTimeout(() => setQuery(trimmed), 300);
    return () => window.clearTimeout(timer);
  }, [composing, trimmed]);

  const select = (hit: SearchHit) => {
    if (hit.scope === 'book-comment' || hit.scope === 'clip-ocr' || hit.scope === 'clip-memo') {
      setPreview(hit);
    } else {
      close();
      if (hit.page !== null && hit.page >= 1 && hit.page <= pageCount) navigate(hit.page);
      else if (hit.scope === 'outline') openOutline();
    }
  };

  useEffect(() => {
    if (!initialHit || initialHitOpened.current) return;
    initialHitOpened.current = true;
    select(initialHit);
  });

  return <>
    <PopupDialog open fullWidth maxWidth="sm" onClose={close} aria-labelledby={titleId} PaperProps={{ id, ref: paperRef,
      onKeyDown: (event: KeyboardEvent) => { if (event.key !== 'Escape') event.stopPropagation(); },
      sx: { m: { xs: 1, sm: 3 }, width: { xs: 'calc(100% - 16px)', sm: 'calc(100% - 48px)' }, maxHeight: 'calc(100% - 16px)' },
    }}>
      <DialogTitle id={`${titleId}-heading`} {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', justifyContent: 'space-between', py: 1 }}>
        <span id={titleId}>{t(BOOK_SEARCH.title)}</span>
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <ViewerPopupRefreshButton disabled={!activeQuery} busy={Boolean(activeQuery) && searching}
            onRefresh={() => { setRefreshVersion((version) => version + 1); }} />
          <ViewerPopupCloseButton onClose={close} />
        </Box>
      </DialogTitle>
      <Box component="form" role="search" sx={{ display: 'flex', gap: 1, px: { xs: 1.5, sm: 3 }, pb: 1.5 }}
        onSubmit={(event) => { event.preventDefault(); if (!composingRef.current) setQuery(trimmed); }}>
        <TextField autoFocus fullWidth size="small" label={t(BOOK_SEARCH.query)} value={input}
          inputProps={{ maxLength: SEARCH_QUERY_MAX_LENGTH }}
          onCompositionStart={() => { composingRef.current = true; setComposing(true); }}
          onCompositionEnd={() => { composingRef.current = false; setComposing(false); }}
          onChange={(event) => { setInput(event.target.value); }} />
        <Button type="submit" variant="contained" disabled={!trimmed}>{t(BOOK_SEARCH.button)}</Button>
      </Box>
      <Tabs value={tab} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
        aria-label={t('searchResultsTitle')} sx={{ borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}
        onChange={(_, next: SearchTab) => { setTab(next); }}>
        {tabs.map((scope) => <Tab key={scope} value={scope} label={t(BOOK_SEARCH.tabs[scope])}
          id={`${id}-tab-${scope}`} aria-controls={`${id}-results-${scope}`}
          sx={{ minWidth: 'auto', px: { xs: 1.25, sm: 1.5 } }} />)}
      </Tabs>
      <DialogContent sx={{ minHeight: { xs: 120, sm: 180 }, px: { xs: 0.5, sm: 1.5 }, py: 1 }}>
        {tabs.map((scope) => <Box hidden={tab !== scope} key={scope} role="tabpanel"
          id={`${id}-results-${scope}`} aria-labelledby={`${id}-tab-${scope}`}>
          {tab === scope && activeQuery && <BookSearchResults key={activeQuery}
            book={book} query={activeQuery} tab={tab} pageCount={pageCount} select={select}
            refreshVersion={refreshVersion} onSearchingChange={setSearching} />}
        </Box>)}
      </DialogContent>
    </PopupDialog>
    {preview?.scope === 'book-comment' && <CommentPreview book={book} id={preview.id} close={() => setPreview(null)} />}
    {preview && preview.scope !== 'book-comment' &&
      <BookClipsDialog book={book} initialClipId={preview.id} onClose={() => setPreview(null)} />}
  </>;
}

function CommentPreview({ book, id, close }: { book: SearchBook; id: string; close: () => void }) {
  useEffect(() => {
    bookCommentsModel.open(book, undefined, id);
    return () => bookCommentsModel.close();
  }, [book, id]);
  return <BookCommentsDialog book={book} onClose={close} />;
}
