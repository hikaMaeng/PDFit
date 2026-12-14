import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, CircularProgress } from '@mui/material';
import { useParams } from 'react-router-dom';
import { PdfGpuViewer, usePdfitI18n, ViewerDocumentHeader, ViewerSessionModel } from '@pdfit/pdfit/client/viewer';
import {
  SHARED_INBOX_PATH, parseSharedBook, parseSharedBookProgress, sharingId,
  type SharedBook, type SharedBookProgressUpdate,
} from '@pdfit/pdfit/common/protocol/book-sharing';
import { changeShare, readShare, ShareRequestError } from './api';
import { senderPath, sharedPdfUrl, sharedVersionQuery } from './paths';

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
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const queue = useRef(Promise.resolve());
  const lastPage = useRef<number | null>(null);

  useEffect(() => {
    if (!sharingId.test(id)) { setFailed(true); return; }
    const abort = new AbortController();
    setLoaded(null); setFailed(false);
    void readShare(url, parseSharedBook, abort.signal).then(async book => {
      const { page } = await readShare(url + '/progress' + sharedVersionQuery(book), parseSharedBookProgress,
        AbortSignal.any([abort.signal, AbortSignal.timeout(2500)])).catch((error: unknown) => {
          if (error instanceof ShareRequestError && error.code === 'SOURCE_CHANGED') throw error;
          return { page: null };
        });
      if (abort.signal.aborted) return;
      document.title = book.name;
      lastPage.current = page;
      setLoaded({ book, page });
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [id, url, attempt]);

  const savePage = useCallback((page: number) => {
    if (!loaded || lastPage.current === page) return;
    lastPage.current = page;
    queue.current = queue.current.then(async () => {
      await changeShare(url + '/progress' + sharedVersionQuery(loaded.book), 'PUT', { page } satisfies SharedBookProgressUpdate);
      setSaveFailed(false);
    }).catch(() => { setSaveFailed(true); });
  }, [url, loaded]);

  return <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>
    <ViewerDocumentHeader folder={loaded?.book.fromEmail ?? (korean ? '공유함' : 'Shared inbox')} filename={loaded?.book.name ?? ''}
      onBack={() => window.location.assign(loaded ? senderPath(loaded.book.from) : SHARED_INBOX_PATH)}
      fullscreen={fullscreen} onToggleFullscreen={() => setFullscreen(value => !value)} />
    {failed
      ? <Alert severity="error" action={<Button color="inherit" onClick={() => setAttempt(value => value + 1)}>
        {korean ? '다시 시도' : 'Retry'}
      </Button>}>{korean ? '이 책을 열 수 없습니다.' : 'This book is unavailable.'}</Alert>
      : loaded?.book.id === id
        ? <>
          {saveFailed && <Alert severity="warning">{korean ? '읽던 쪽을 저장하지 못했습니다.' : 'The reading position could not be saved.'}</Alert>}
          {!fullscreen && <Box sx={{ display: 'flex', justifyContent: 'flex-end', px: 2 }}>
            <Button href={sharedPdfUrl(loaded.book)} size="small">{korean ? 'PDF 원본 열기' : 'Open original PDF'}</Button>
          </Box>}
          <PdfGpuViewer key={id} url={sharedPdfUrl(loaded.book)}
            readOnly initialPage={loaded.page} onPageChange={savePage} uiHidden={fullscreen}
            colorAdjustments={colorAdjustments} onColorAdjustmentsChange={model.setColorAdjustments} />
        </>
        : <CircularProgress sx={{ m: 2 }} />}
  </Box>;
}
