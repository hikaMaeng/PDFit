import { useEffect, useState } from 'react';
import { Box, List, ListItem, ListItemButton, ListItemText, Typography } from '@mui/material';
import { accountScopedResourceUrl, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { parseReceivedBooks, SHARED_BOOK_VIEWER, type SharedBook } from '@pdfit/pdfit/common/protocol/book-sharing';
import { readShare } from './api';

export default function ReceivedBooks() {
  const { language } = usePdfitI18n();
  const [books, setBooks] = useState<SharedBook[]>([]);
  useEffect(() => {
    let abort: AbortController | undefined;
    const refresh = () => {
      abort?.abort();
      const request = abort = new AbortController();
      void readShare('', parseReceivedBooks, request.signal).then(({ incoming }) => {
        if (!request.signal.aborted) setBooks(incoming);
      }).catch(() => { if (!request.signal.aborted) setBooks([]); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('folders-changed', refresh);
    return () => {
      abort?.abort();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('folders-changed', refresh);
    };
  }, []);

  if (!books.length) return null;
  return <Box component="section" sx={{ mb: 2 }}>
    <Typography component="h2" variant="subtitle1" fontWeight={700}>{language === 'ko' ? '받은 책' : 'Received books'}</Typography>
    <List dense disablePadding>
      {books.map(book => <ListItem key={book.id} disablePadding>
        <ListItemButton component="a" href={accountScopedResourceUrl('/viewer' + SHARED_BOOK_VIEWER + '/' + book.id)}
          target="_blank" rel="noopener">
          <ListItemText primary={book.name} />
        </ListItemButton>
      </ListItem>)}
    </List>
  </Box>;
}
