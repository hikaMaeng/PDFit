import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Box, CircularProgress } from '@mui/material';
import { useParams } from 'react-router-dom';
import { accountScopedResourceUrl, PdfGpuViewer, usePdfitI18n, ViewerDocumentHeader, ViewerSessionModel } from '@pdfit/pdfit/client/viewer';
import {
  BOOK_SHARING_PATH, parseSharedBook, parseSharedBookProgress, sharingId,
  type SharedBook, type SharedBookProgressUpdate,
} from '@pdfit/pdfit/common/protocol/book-sharing';
import { changeShare, readShare } from './api';

function versionQuery(book: SharedBook) {
  return book.versionId ? '?version=' + encodeURIComponent(book.versionId) : '';
}

export default function SharedReader() {
  const { id = '' } = useParams<{ id: string }>();
  const url = '/books/' + id;
  const { language } = usePdfitI18n();
  const korean = language === 'ko';
  const model = useMemo(() => new ViewerSessionModel(), [id]);
  const colorAdjustments = useSyncExternalStore(model.subscribe, model.getColorAdjustments);
  const [loaded, setLoaded] = useState<{ book: SharedBook; page: number | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const queue = useRef(Promise.resolve());
  const lastPage = useRef<number | null>(null);

  useEffect(() => {
    if (!sharingId.test(id)) { setFailed(true); return; }
    const abort = new AbortController();
    setLoaded(null); setFailed(false);
    void readShare(url, parseSharedBook, abort.signal).then(async book => {
      const { page } = await readShare(url + '/progress' + versionQuery(book), parseSharedBookProgress, abort.signal);
      if (abort.signal.aborted) return;
      document.title = book.name;
      lastPage.current = page;
      setLoaded({ book, page });
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [id, url]);

  const savePage = useCallback((page: number) => {
    if (!loaded || lastPage.current === page) return;
    lastPage.current = page;
    queue.current = queue.current.then(async () => {
      await changeShare(url + '/progress' + versionQuery(loaded.book), 'PUT', { page } satisfies SharedBookProgressUpdate);
      setSaveFailed(false);
    }).catch(() => { setSaveFailed(true); });
  }, [url, loaded]);

  return <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>
    <ViewerDocumentHeader folder={korean ? '받은 책' : 'Received books'} filename={loaded?.book.name ?? ''}
      onBack={() => window.location.assign('/recent-books')}
      fullscreen={fullscreen} onToggleFullscreen={() => setFullscreen(value => !value)} />
    {failed
      ? <Alert severity="error">{korean ? '이 책을 열 수 없습니다.' : 'This book is unavailable.'}</Alert>
      : loaded?.book.id === id
        ? <>
          {saveFailed && <Alert severity="warning">{korean ? '읽던 쪽을 저장하지 못했습니다.' : 'The reading position could not be saved.'}</Alert>}
          <PdfGpuViewer key={id} url={accountScopedResourceUrl(BOOK_SHARING_PATH + url + '/pdf' + versionQuery(loaded.book))}
            readOnly initialPage={loaded.page} onPageChange={savePage} uiHidden={fullscreen}
            colorAdjustments={colorAdjustments} onColorAdjustmentsChange={model.setColorAdjustments} />
        </>
        : <CircularProgress sx={{ m: 2 }} />}
  </Box>;
}
