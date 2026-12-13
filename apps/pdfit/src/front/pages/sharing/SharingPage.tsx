import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Box, Button, CircularProgress, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { accountScopedResourceUrl, usePdfitI18n } from '@pdfit/pdfit/client/service';
import {
  parseBookSharingState, parseShareBooksResponse, parseShareCatalog, parseShareFolderBooks, SHARED_BOOKS_PAGE, sharingId,
  type BookSharingState, type ShareBooksRequest, type ShareCatalog,
} from '@pdfit/pdfit/common/protocol/book-sharing';
import { activeSession } from '../../auth/scope';
import { changeShare, readShare, ShareRequestError } from './api';

export default function SharingPage() {
  const { language } = usePdfitI18n();
  const korean = language === 'ko';
  const accountId = activeSession().accountId;
  const [catalog, setCatalog] = useState<ShareCatalog | null>(null);
  const [library, setLibrary] = useState<BookSharingState | null>(null);
  const [kind, setKind] = useState<'book' | 'tag'>('book');
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<string[]>([]);
  const [filename, setFilename] = useState('');
  const [tag, setTag] = useState('');
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    const refresh = () => {
      void Promise.all([
        readShare('', parseBookSharingState, abort.signal),
        readShare('/catalog', parseShareCatalog, abort.signal),
      ]).then(([state, nextCatalog]) => {
        if (!abort.signal.aborted) { setLibrary(state); setCatalog(nextCatalog); }
      }).catch(() => { if (!abort.signal.aborted) setError('SHARE_FAILED'); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { abort.abort(); window.removeEventListener('focus', refresh); };
  }, []);

  useEffect(() => {
    if (!folder) return;
    const abort = new AbortController();
    void readShare('/catalog/books?folder=' + encodeURIComponent(folder), parseShareFolderBooks, abort.signal)
      .then(result => { if (!abort.signal.aborted) setFiles(result.books); })
      .catch(() => { if (!abort.signal.aborted) setError('SHARE_FAILED'); });
    return () => abort.abort();
  }, [folder]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const target = recipient.trim().toLowerCase();
    if (busy || !sharingId.test(target)) return;
    const body: ShareBooksRequest = kind === 'book'
      ? { kind, recipient: target, folder, filename }
      : { kind, recipient: target, tag };
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await changeShare('', 'POST', body);
      const result = parseShareBooksResponse(await response.json());
      if (!result) throw new ShareRequestError('SHARE_FAILED');
      setNotice(korean ? `${result.count}권을 공유했습니다.` : `Books shared: ${result.count}.`);
      setLibrary(await readShare('', parseBookSharingState));
    } catch (failure) {
      setError(failure instanceof ShareRequestError ? failure.code : 'SHARE_FAILED');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true); setError(''); setNotice('');
    try {
      await changeShare('/grants/' + id, 'DELETE');
      setLibrary(await readShare('', parseBookSharingState));
    } catch {
      setError('SHARE_FAILED');
    } finally {
      setBusy(false);
    }
  }

  const errorText = error === 'RECIPIENT_UNAVAILABLE'
    ? (korean ? '이 공유 코드로 받을 수 있는 계정을 찾지 못했습니다.' : 'No active account has this sharing code.')
    : error === 'BOOK_UNAVAILABLE' || error === 'SOURCE_CHANGED'
      ? (korean ? '공유할 PDF가 없거나 파일이 바뀌었습니다. 목록을 확인하고 다시 시도하세요.' : 'A PDF is missing or changed. Check the selection and try again.')
      : error === 'INVALID_SHARE'
        ? (korean ? '받을 계정과 공유할 책을 확인하세요.' : 'Check the recipient and selected books.')
        : (korean ? '공유 작업을 완료하지 못했습니다.' : 'Could not complete the sharing operation.');

  return <Stack spacing={3} sx={{ p: { xs: 2, sm: 3 }, maxWidth: 800, width: '100%', mx: 'auto' }}>
    <Typography component="h1" variant="h5">{korean ? '책 공유' : 'Book sharing'}</Typography>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <TextField value={accountId} label={korean ? '내 공유 코드' : 'My sharing code'} size="small" fullWidth
        InputProps={{ readOnly: true }} inputProps={{ onFocus: event => event.currentTarget.select() }} />
      <Button onClick={() => { void navigator.clipboard.writeText(accountId).then(
        () => setNotice(korean ? '공유 코드를 복사했습니다.' : 'Sharing code copied.'),
        () => setError('SHARE_FAILED'),
      ); }}>{korean ? '복사' : 'Copy'}</Button>
    </Stack>
    {error && <Alert severity="error" onClose={() => setError('')}>{errorText}</Alert>}
    {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
    <Box component="form" onSubmit={submit}>
      <Stack spacing={2}>
        <TextField value={recipient} onChange={event => setRecipient(event.target.value)}
          label={korean ? '받을 계정의 공유 코드' : 'Recipient sharing code'} required fullWidth size="small" />
        <TextField select size="small" value={kind} label={korean ? '공유할 항목' : 'Share by'}
          onChange={event => setKind(event.target.value === 'tag' ? 'tag' : 'book')}>
          <MenuItem value="book">{korean ? '책 한 권' : 'One book'}</MenuItem>
          <MenuItem value="tag">{korean ? '태그가 붙은 책' : 'Books with a tag'}</MenuItem>
        </TextField>
        {kind === 'book' ? <>
          <TextField select size="small" label={korean ? '폴더' : 'Folder'} value={folder}
            onChange={event => { setFolder(event.target.value); setFiles([]); setFilename(''); }}>
            <MenuItem value="">{korean ? '폴더 선택' : 'Select folder'}</MenuItem>
            {catalog?.folders.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
          </TextField>
          <TextField select size="small" label={korean ? '책' : 'Book'} value={filename} disabled={!files.length}
            onChange={event => setFilename(event.target.value)}>
            <MenuItem value="">{korean ? '책 선택' : 'Select book'}</MenuItem>
            {files.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
          </TextField>
        </> : <TextField select size="small" label={korean ? '태그' : 'Tag'} value={tag}
          helperText={korean ? '지금 이 태그가 붙은 책을 공유합니다.' : 'Shares the books currently tagged.'}
          onChange={event => setTag(event.target.value)}>
          <MenuItem value="">{korean ? '태그 선택' : 'Select tag'}</MenuItem>
          {catalog?.tags.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
        </TextField>}
        <Button type="submit" variant="contained" sx={{ alignSelf: 'flex-start' }}
          disabled={busy || !sharingId.test(recipient.trim().toLowerCase()) || recipient.trim().toLowerCase() === accountId ||
            (kind === 'book' ? !folder || !filename : !tag)}>
          {busy ? <CircularProgress size={20} /> : korean ? '공유하기' : 'Share books'}
        </Button>
      </Stack>
    </Box>
    <Divider />
    <Stack spacing={1}>
      <Typography component="h2" variant="h6">{korean ? '받은 책' : 'Received books'}</Typography>
      {library?.incoming.map(book => <Button key={book.id} sx={{ justifyContent: 'flex-start', textAlign: 'start' }}
        href={accountScopedResourceUrl('/viewer' + SHARED_BOOKS_PAGE + '/' + book.id)}
        target="_blank" rel="noopener">{book.name}</Button>)}
      {library && library.incoming.length === 0 && <Typography color="text.secondary">{korean ? '받은 책이 없습니다.' : 'No received books.'}</Typography>}
    </Stack>
    <Stack spacing={1}>
      <Typography component="h2" variant="h6">{korean ? '보낸 책' : 'Sent books'}</Typography>
      {library?.outgoing.map(grant => <Stack key={grant.id} direction="row" spacing={2} alignItems="center">
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography sx={{ overflowWrap: 'anywhere' }}>{grant.name}</Typography>
          <Typography variant="caption" color="text.secondary">{grant.recipient}</Typography>
        </Box>
        <Button color="error" size="small" disabled={busy} onClick={() => { void revoke(grant.id); }}>
          {korean ? '공유 취소' : 'Revoke'}
        </Button>
      </Stack>)}
      {library && library.outgoing.length === 0 && <Typography color="text.secondary">{korean ? '보낸 책이 없습니다.' : 'No sent books.'}</Typography>}
    </Stack>
  </Stack>;
}
