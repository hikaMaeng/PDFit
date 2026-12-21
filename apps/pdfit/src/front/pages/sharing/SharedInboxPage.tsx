import { useCallback } from 'react';
import { Alert, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link, useParams } from 'react-router-dom';
import { LibrarySelectionPage, LibraryFolderTitle, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { SHARED_INBOX_PATH, parseInbox } from '@pdfit/pdfit/common/protocol/book-sharing';
import { invalidateInbox, refreshInbox, useSharedInbox } from './inbox';
import { changeShare, readShare } from './api';
import { SHARING } from './resource';
import { senderPath } from './paths';

export default function SharedInboxPage() {
  const { senderId } = useParams<{ senderId?: string }>();
  const { language, t } = usePdfitI18n();
  const { senders, loading, failed } = useSharedInbox();
  const korean = language === 'ko';
  const label = korean ? '공유함' : 'Shared inbox';
  const empty = korean ? '받은 책이 없습니다.' : 'No shared books.';
  const group = senders.find(({ id }) => id === senderId);
  const load = useCallback(async () => {
    const { incoming } = await readShare('/library', parseInbox);
    return incoming.filter(book => book.from === senderId).map(book => ({
      ...book, filename: book.name,
      removeFromSelection: async () => {
        try { await changeShare('/incoming/' + book.id, 'DELETE'); }
        catch { throw new Error(t(SHARING.FAILED)); }
        finally { invalidateInbox(); }
      },
    }));
  }, [senderId, t]);

  if (group) return <LibrarySelectionPage key={group.id} selection={{
    title: <LibraryFolderTitle name={group.email} parent={{ name: label, href: SHARED_INBOX_PATH }} />,
    empty, load, listTestId: 'incoming-book-list',
  }} />;

  return <Stack spacing={2} sx={{ width: '100%' }}>
    <LibraryFolderTitle name={label} />
    {failed && <Alert severity="error" action={<Button color="inherit" size="small" onClick={refreshInbox}>
      {korean ? '다시 시도' : 'Retry'}
    </Button>}>{korean ? '공유함을 불러오지 못했습니다.' : 'Could not load shared books.'}</Alert>}
    {loading && <CircularProgress size={24} sx={{ alignSelf: 'center' }} />}
    {!loading && !failed && (senders.length ? <Stack spacing={0.5} alignItems="flex-start">
      {senders.map(sender => <Button key={sender.id} component={Link} to={senderPath(sender.id)}>{sender.email}</Button>)}
    </Stack> : <Typography color="text.secondary">{empty}</Typography>)}
  </Stack>;
}
