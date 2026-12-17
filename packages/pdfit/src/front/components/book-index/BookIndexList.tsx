import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo } from 'react';
import { Box, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { bookIndexDestination, type BookIndexEntry, type BookIndexPageMap } from '../../../common/protocol/book-index/index.js';
import { type PdfitI18n, usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { groupBookIndexEntries } from '../../model/book-index/groups.js';
import { RSC } from './resource.js';

type Props = {
  grouped: ReturnType<typeof groupBookIndexEntries>;
  hasEntries: boolean;
  sectionId: string;
  firstPdfPage: number | null;
  pageMap?: BookIndexPageMap;
  pageCount: number;
  disabled: boolean;
  onEdit?: (entry: BookIndexEntry) => void;
  onPage: (page: number) => void;
};

const indexRowsSx = (theme: Theme) => ({
  '& ul': { listStyle: 'none', p: 0, m: 0 },
  '& li': {
    display: 'flex', alignItems: 'baseline', gap: 1, p: 0.5, flexWrap: 'wrap', borderBottom: 1, borderColor: 'divider',
    contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 27px',
  },
  '& .book-index-term': {
    typography: 'body2', minWidth: 0, overflowWrap: 'anywhere', flex: '1 1 8rem',
  },
  '& .book-index-links': {
    display: 'flex', gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%', alignItems: 'center',
  },
  '& button': {
    typography: 'button', backgroundColor: 'transparent', cursor: 'pointer',
    '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 1 },
    '&:disabled': { cursor: 'default', color: 'action.disabled' },
  },
  '& .book-index-page': {
    color: 'primary.main', borderRadius: 1, minWidth: 36, px: 0.75, py: 0.125,
    border: `1px solid ${alpha(theme.palette.primary.main, 0.5)}`, fontSize: theme.typography.pxToRem(13),
    fontVariantNumeric: 'tabular-nums',
    '&:hover:not(:disabled)': {
      borderColor: 'primary.main', backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.hoverOpacity),
    },
    '&:disabled': { borderColor: 'action.disabledBackground' },
  },
  '& .book-index-edit': {
    display: 'inline-grid', placeItems: 'center', border: 0, borderRadius: '50%', p: '5px', color: 'action.active',
    '&:hover:not(:disabled)': { backgroundColor: 'action.hover' },
  },
});

export const BookIndexList = memo(function BookIndexList({ grouped, hasEntries, sectionId, firstPdfPage, pageMap, pageCount, disabled, onEdit, onPage }: Props) {
  const { t } = usePdfitI18n();
  const { groups, results } = grouped;
  const toPdfPage = (page: number) => firstPdfPage === null ? null : bookIndexDestination(page, firstPdfPage, pageMap);

  if (!results.length) return <Typography color="text.secondary" variant="body2" sx={{ py: 2 }}>
    {t(hasEntries ? RSC.VIEWER_INDEX_NO_MATCH_MESSAGE : RSC.VIEWER_INDEX_EMPTY_MESSAGE)}
  </Typography>;

  return <Box sx={indexRowsSx}>
    {results.some(({ pages }) => (toPdfPage(pages.at(-1)!) ?? 0) > pageCount) &&
      <DismissibleAlert severity="warning" sx={{ mb: 1 }}>{t(RSC.VIEWER_INDEX_RANGE_ALERT)}</DismissibleAlert>}
    {[...groups].map(([group, groupEntries]) => <Box component="section" id={`${sectionId}-${group}`} tabIndex={-1} aria-label={group} key={group}>
      <Typography component="h3" variant="subtitle2" sx={{ px: 1, py: 0.5, mt: 1, bgcolor: 'action.hover', borderRadius: 0.5 }}>{group}</Typography>
      <ul>
        {groupEntries.map((entry) => <BookIndexRow t={t} key={entry.term} entry={entry} firstPdfPage={firstPdfPage}
          pageMap={pageMap} pageCount={pageCount} disabled={disabled} onEdit={onEdit} onPage={onPage} />)}
      </ul>
    </Box>)}
  </Box>;
});

type RowProps = Omit<Props, 'grouped' | 'hasEntries' | 'sectionId'> & { entry: BookIndexEntry; t: PdfitI18n['t'] };

const BookIndexRow = memo(function BookIndexRow({ t, entry, firstPdfPage, pageMap, pageCount, disabled, onEdit, onPage }: RowProps) {
  return <li>
    <span className="book-index-term" dir="auto">{entry.term}</span>
    <div className="book-index-links">
      {entry.pages.map((page) => {
        const destination = firstPdfPage === null ? null : bookIndexDestination(page, firstPdfPage, pageMap);
        const label = destination === null ? null : t(RSC.VIEWER_INDEX_TARGET_LABEL, { pdf: destination, book: page });
        return <button className="book-index-page" key={page} type="button" disabled={disabled || destination === null || destination > pageCount}
          title={label ?? undefined} aria-label={label ?? undefined} onClick={() => { if (destination !== null) onPage(destination); }}>
          {destination ?? page}
        </button>;
      })}
      {onEdit && <button className="book-index-edit" type="button" disabled={disabled} title={t('edit')} aria-label={t('edit')} onClick={() => onEdit(entry)}>
        <EditOutlinedIcon fontSize="small" />
      </button>}
    </div>
  </li>;
});
