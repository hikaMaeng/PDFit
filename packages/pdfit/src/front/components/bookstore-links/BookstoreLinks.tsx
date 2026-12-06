import { useCallback, useState, useSyncExternalStore } from 'react';
import { Box, IconButton, Tooltip } from '@mui/material';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { BOOKSTORES, bookstoreLinksUrl, type BookstoreBook } from '../../../common/protocol/bookstore-links/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { bookstoreLinksModel } from './model.js';
import { BOOKSTORE_LINK, BOOKSTORE_NAME } from './resource.js';
import { EditBookstoreLinksDialog } from './EditBookstoreLinksDialog.js';

const stores = {
  yes24: { mark: 'YES24', color: '#9fd7ff' },
  kyobo: { mark: 'KYOBO', color: '#c9ed88' },
};
const unavailable = () => undefined;
const iconSx = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  minWidth: 40, height: 23, px: .5, boxSizing: 'border-box', border: '1px solid',
  borderRadius: .75, fontSize: '0.625rem', fontWeight: 800, lineHeight: 1,
} as const;

export function BookstoreLinks({ book, active }: { book: BookstoreBook; active: boolean }) {
  const { t } = usePdfitI18n();
  const [editing, setEditing] = useState(false);
  const url = bookstoreLinksUrl(book);
  const show = active || editing;
  const subscribe = useCallback((listener: () => void) =>
    show ? bookstoreLinksModel.subscribe(url, listener) : () => {}, [show, url]);
  const data = useSyncExternalStore(subscribe, () => bookstoreLinksModel.get(url), unavailable);
  const editLabel = t(BOOKSTORE_LINK.EDIT);

  return <Box data-testid="pdf-cover-bookstore-links" sx={{ display: 'flex', alignItems: 'center', gap: .75, flexWrap: 'wrap' }}>
    {BOOKSTORES.map((store) => {
      const { mark, color } = stores[store];
      const href = data?.matches[store];
      const labelKey = href ? BOOKSTORE_LINK.OPEN
        : data?.cleared.includes(store) ? BOOKSTORE_LINK.CLEARED
        : href === null ? BOOKSTORE_LINK.MISSING : BOOKSTORE_LINK.UNRESOLVED;
      const label = t(labelKey, { store: t(BOOKSTORE_NAME[store]) });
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
    <Tooltip title={editLabel}>
      <IconButton aria-label={editLabel} aria-haspopup="dialog" data-testid="pdf-cover-bookstore-edit"
        size="small" onClick={() => setEditing(true)} sx={{ color: 'rgba(255,255,255,.9)', p: .25 }}>
        <EditOutlinedIcon sx={{ fontSize: 18 }} />
      </IconButton>
    </Tooltip>
    {editing && <EditBookstoreLinksDialog url={url} matches={data === null ? null : data?.matches} onClose={() => setEditing(false)} />}
  </Box>;
}
