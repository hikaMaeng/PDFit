import { useCallback, useSyncExternalStore } from 'react';
import { Box, Tooltip } from '@mui/material';
import { BOOKSTORES, bookstoreLinksUrl, type BookstoreBook } from '../../../common/protocol/bookstore-links/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { bookstoreLinksModel } from './model.js';
import { BOOKSTORE_LINK } from './resource.js';

const stores = {
  yes24: { name: 'YES24', mark: 'YES24', color: '#9fd7ff' },
  kyobo: { name: '교보문고', mark: 'KYOBO', color: '#c9ed88' },
};
const unavailable = () => undefined;
const iconSx = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  minWidth: 40, height: 23, px: .5, boxSizing: 'border-box', border: '1px solid',
  borderRadius: .75, fontSize: '0.625rem', fontWeight: 800, lineHeight: 1,
} as const;

export function BookstoreLinks({ book, active }: { book: BookstoreBook; active: boolean }) {
  const { t } = usePdfitI18n();
  const url = bookstoreLinksUrl(book);
  const subscribe = useCallback((listener: () => void) =>
    active ? bookstoreLinksModel.subscribe(url, listener) : () => {}, [active, url]);
  const matches = useSyncExternalStore(subscribe, () => bookstoreLinksModel.get(url), unavailable);

  return <Box data-testid="pdf-cover-bookstore-links" sx={{ display: 'flex', gap: .75, flexWrap: 'wrap' }}>
    {BOOKSTORES.map((store) => {
      const { name, mark, color } = stores[store];
      const href = matches?.[store];
      const label = t(href ? BOOKSTORE_LINK.OPEN : href === null ? BOOKSTORE_LINK.MISSING : BOOKSTORE_LINK.UNRESOLVED, { store: name });
      const testId = `pdf-cover-bookstore-${store}`;
      return <Tooltip key={store} title={label}>
        {href
          ? <Box component="a" href={href} target="_blank" rel="noopener noreferrer" draggable={false}
              data-testid={testId} data-state="found" aria-label={label}
              sx={{ ...iconSx, bgcolor: color, borderColor: color, color: '#13171b', textDecoration: 'none',
                '&:hover': { filter: 'brightness(1.15)' }, '&:focus-visible': { outline: '2px solid white', outlineOffset: 2 } }}>
              {mark}
            </Box>
          : <Box component="span" role="img" aria-label={label} data-testid={testId} data-state={href === null ? 'missing' : 'unresolved'}
              sx={{ ...iconSx, cursor: 'default', color: href === null ? '#b4b5b8' : color,
                borderColor: 'currentColor', borderStyle: href === null ? 'solid' : 'dashed', bgcolor: href === null ? '#3b3d40' : 'transparent' }}>
              {mark}
            </Box>}
      </Tooltip>;
    })}
  </Box>;
}
