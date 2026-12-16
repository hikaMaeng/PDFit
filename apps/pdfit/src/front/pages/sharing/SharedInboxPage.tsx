import { memo, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link, useParams } from 'react-router-dom';
import {
  LibraryBookCollection, LibraryBookItem, LibraryFolderTitle, LibraryViewToggle, PdfListHeader, usePdfitI18n,
  type LibraryView,
} from '@pdfit/pdfit/client/service';
import { SHARED_INBOX_PATH } from '@pdfit/pdfit/common/protocol/book-sharing';
import { refreshInbox, useSharedInbox } from './inbox';
import { senderPath, sharedPdfUrl, sharedViewerHref } from './paths';

const viewKey = 'pdfit.library.view';

const SharedRow = memo(function SharedRow({ view, folder, filename, size, url, href }: {
  view: LibraryView; folder: string; filename: string; size?: number; url: string; href: string;
}) {
  return <LibraryBookItem view={view} folder={folder} filename={filename}
    size={size} tags={[]} tagColors={{}} tagIcons={{}} hideFileActions
    readOnlySource={{ url, viewerHref: href, viewerTarget: '_self', preview: true }} />;
});

export default function SharedInboxPage() {
  const { senderId } = useParams<{ senderId?: string }>();
  const { language } = usePdfitI18n();
  const { senders, loading, failed } = useSharedInbox();
  const [view, setView] = useState<LibraryView>(() => localStorage.getItem(viewKey) === 'covers' ? 'covers' : 'list');
  const korean = language === 'ko';
  const label = korean ? '공유함' : 'Shared inbox';
  const group = senders.find(({ id }) => id === senderId);

  return <Stack spacing={2} sx={{ width: '100%' }}>
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 1 }}>
      <LibraryFolderTitle name={group?.email ?? label} parent={group ? { name: label, href: SHARED_INBOX_PATH } : undefined} />
      {group && <LibraryViewToggle view={view} onChange={next => { setView(next); localStorage.setItem(viewKey, next); }} />}
    </Box>
    {failed && <Alert severity="error" action={<Button color="inherit" size="small" onClick={refreshInbox}>
      {korean ? '다시 시도' : 'Retry'}
    </Button>}>{korean ? '공유함을 불러오지 못했습니다.' : 'Could not load shared books.'}</Alert>}
    {loading && <CircularProgress size={24} sx={{ alignSelf: 'center' }} />}
    {group ? <>
      {view === 'list' && <PdfListHeader />}
      <LibraryBookCollection view={view} items={group.books} resetKey={group.id} listTestId="incoming-book-list"
        renderItem={book => <SharedRow key={book.id} view={view} folder={group.id} filename={book.name}
          size={book.size} url={sharedPdfUrl(book)} href={sharedViewerHref(book.id)} />} />
    </> : !loading && !failed && (senders.length ? <Stack spacing={0.5} alignItems="flex-start">
      {senders.map(sender => <Button key={sender.id} component={Link} to={senderPath(sender.id)}>{sender.email}</Button>)}
    </Stack> : <Typography color="text.secondary">{korean ? '받은 책이 없습니다.' : 'No shared books.'}</Typography>)}
  </Stack>;
}
