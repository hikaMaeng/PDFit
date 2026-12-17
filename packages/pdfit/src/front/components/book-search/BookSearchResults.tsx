import { DismissibleAlert } from '../DismissibleAlert.js';
import { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, List, ListItem, ListItemButton, Typography } from '@mui/material';
import type { BookSearchScope, ContentSearchHit, SearchBook } from '../../../common/protocol/search/index.js';
import type { SemanticSearchResult } from '../../../common/protocol/embedding-search/index.js';
import { searchApi } from '../../api/search.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { BOT } from '../book-bot/resource.js';
import { BOOK_SEARCH, type SearchTab } from './resource.js';
import { subscribeBookContentChanges } from '../../model/bookContentEvents.js';

export type SearchHit = ContentSearchHit & { scope: BookSearchScope };
type Response = { hits: SearchHit[]; hasMore?: boolean; status?: SemanticSearchResult['status'] };

export function BookSearchResults({ book, query, tab, pageCount, select, refreshVersion, onSearchingChange }: {
  book: SearchBook; query: string; tab: SearchTab; pageCount: number; select: (hit: SearchHit) => void;
  refreshVersion: number; onSearchingChange: (searching: boolean) => void;
}) {
  const { t } = usePdfitI18n();
  const [request, setRequest] = useState<Response | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let requestedRevision = 0;
    let searching = false;
    let timer: number | undefined;
    const search = async () => {
      timer = undefined;
      searching = true;
      onSearchingChange(true);
      const revision = requestedRevision;
      try {
        const response: Response = tab === 'semantic'
          ? await searchApi.bookSemantic(book, query, controller.signal)
          : await searchApi.bookContent(book, tab, query, controller.signal).then(({ hits, hasMore }) => ({
            hits: hits.map((hit) => ({ ...hit, scope: tab })), hasMore,
          }));
        if (!controller.signal.aborted && revision === requestedRevision) setRequest(response);
      } catch {
        if (!controller.signal.aborted && revision === requestedRevision) setRequest('error');
      } finally {
        searching = false;
        if (!controller.signal.aborted) {
          if (revision !== requestedRevision) scheduleSearch();
          else onSearchingChange(false);
        }
      }
    };
    const scheduleSearch = () => {
      if (searching || timer !== undefined) return;
      timer = window.setTimeout(() => void search(), tab === 'semantic' ? 400 : 150);
    };
    void search();
    const invalidate = () => {
      requestedRevision += 1;
      scheduleSearch();
    };
    const unsubscribe = subscribeBookContentChanges(book, (kind) => {
      const scope = kind === 'comments' ? 'book-comment' : kind;
      if (scope === 'index' || (tab !== 'semantic' && scope !== tab)) return;
      invalidate();
    });
    const onFocus = () => { if (!searching) invalidate(); };
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) onFocus(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onShow);
    return () => {
      controller.abort();
      onSearchingChange(false);
      window.clearTimeout(timer);
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onShow);
    };
  }, [attempt, book, onSearchingChange, query, refreshVersion, tab]);

  if (request === 'loading') return <Box sx={{ display: 'grid', justifyContent: 'center', py: 3 }}>
    <CircularProgress size={24} aria-label={t('loading')} />
  </Box>;
  if (request === 'error' || request.status === 'unavailable') return <DismissibleAlert severity="error"
    action={<Button color="inherit" onClick={() => { setRequest('loading'); setAttempt(attempt + 1); }}>{t('retry')}</Button>}>
    {t('searchContentFailed')}
  </DismissibleAlert>;
  if (request.status === 'unconfigured') return <DismissibleAlert severity="info">{t('semanticNoModel')}</DismissibleAlert>;
  return <>
    {request.status === 'indexing' && <Alert severity="info">{t('semanticIndexing')}</Alert>}
    {request.hits.length === 0 && request.status !== 'indexing' &&
      <Typography color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>{t('searchContentEmpty')}</Typography>}
    {request.hasMore && <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, pb: 1 }}>
      {t('searchContentLimited', { count: request.hits.length })}
    </Typography>}
    {request.hits.length > 0 && <List disablePadding>
      {request.hits.map((hit) => <ListItem key={`${hit.scope}:${hit.id}`} disablePadding divider>
        <ListItemButton component="button" type="button" onClick={() => select(hit)}
          disabled={hit.scope === 'page-ocr' && (hit.page === null || hit.page < 1 || hit.page > pageCount)}
          sx={{ display: 'block', width: '100%', textAlign: 'start', overflowWrap: 'anywhere' }}>
          {hit.scope === 'bot-session' && <Typography component="span" variant="body2" display="block" fontWeight={700} dir="auto">
            {hit.title || t(BOT.UNTITLED)}
          </Typography>}
          {hit.snippet !== hit.title && <Typography component="span" variant="body2" display="block" dir="auto">{hit.snippet}</Typography>}
          {(tab === 'semantic' || hit.page !== null) && <Typography component="span" variant="caption" color="text.secondary">
            {tab === 'semantic' && t(BOOK_SEARCH.tabs[hit.scope])}
            {tab === 'semantic' && hit.page !== null && ' · '}
            {hit.page !== null && t('clipPage', { page: hit.page })}
          </Typography>}
        </ListItemButton>
      </ListItem>)}
    </List>}
  </>;
}
