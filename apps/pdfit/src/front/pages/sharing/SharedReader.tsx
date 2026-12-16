import { useEffect, useState } from 'react';
import { Alert, Button, CircularProgress } from '@mui/material';
import { useParams } from 'react-router-dom';
import { usePdfitI18n } from '@pdfit/pdfit/client/viewer';
import { viewerUrl } from '@pdfit/pdfit/front/viewer/openViewer';
import { parseInbox, sharingId } from '@pdfit/pdfit/common/protocol/book-sharing';
import { readShare } from './api';

// Preserve bookmarks to the old shared reader, including pre-grant object identifiers.
export default function SharedReader() {
  const { id = '' } = useParams<{ id: string }>();
  const { language } = usePdfitI18n();
  const korean = language === 'ko';
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!sharingId.test(id)) { setFailed(true); return; }
    const abort = new AbortController();
    void readShare('/library', parseInbox, abort.signal).then(({ incoming }) => {
      if (abort.signal.aborted) return;
      const book = incoming.find(item => item.id === id) ?? incoming.find(item => item.versionId === id);
      if (!book) { setFailed(true); return; }
      window.location.replace(viewerUrl({ folder: book.folder, filename: book.name }));
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [id]);
  return failed ? <Alert severity="error" action={<Button color="inherit" onClick={() => location.reload()}>
    {korean ? '다시 시도' : 'Retry'}
  </Button>}>{korean ? '이 책을 열 수 없습니다.' : 'This book is unavailable.'}</Alert> : <CircularProgress sx={{ m: 2 }} />;
}
