import { memo } from 'react';
import { Alert, Box, Button, IconButton, Stack, Typography } from '@mui/material';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import type { BookIndexEntry } from '../../../common/protocol/book-index/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { groupBookIndexEntries } from '../../model/book-index/groups.js';
import { RSC } from './resource.js';

type Props = {
  grouped: ReturnType<typeof groupBookIndexEntries>;
  hasEntries: boolean;
  sectionId: string;
  firstPdfPage: number | null;
  pageCount: number;
  disabled: boolean;
  onEdit?: (entry: BookIndexEntry) => void;
  onPage: (page: number) => void;
};

export const BookIndexList = memo(function BookIndexList({ grouped, hasEntries, sectionId, firstPdfPage, pageCount, disabled, onEdit, onPage }: Props) {
  const { t } = usePdfitI18n();
  const { groups, results } = grouped;

  if (!results.length) return <Typography color="text.secondary" variant="body2" sx={{ py: 2 }}>
    {t(hasEntries ? RSC.VIEWER_INDEX_NO_MATCH_MESSAGE : RSC.VIEWER_INDEX_EMPTY_MESSAGE)}
  </Typography>;

  return <>
    {firstPdfPage !== null && results.some(({ pages }) => pages.at(-1)! + firstPdfPage - 1 > pageCount) &&
      <Alert severity="warning" sx={{ mb: 1 }}>{t(RSC.VIEWER_INDEX_RANGE_ALERT)}</Alert>}
    {[...groups].map(([group, groupEntries]) => <Box component="section" id={`${sectionId}-${group}`} tabIndex={-1} aria-label={group} key={group}>
      <Typography component="h3" variant="subtitle2" sx={{ px: 1, py: 0.5, mt: 1, bgcolor: 'action.hover', borderRadius: 0.5 }}>{group}</Typography>
      <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {groupEntries.map((entry) => <Stack component="li" key={entry.term} direction="row" alignItems="baseline" gap={1}
          sx={{ py: 0.5, px: 0.5, flexWrap: 'wrap', borderBottom: 1, borderColor: 'divider' }}>
          <Typography variant="body2" dir="auto" sx={{ minWidth: 0, overflowWrap: 'anywhere', flex: '1 1 8rem' }}>{entry.term}</Typography>
          <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%', alignItems: 'center' }}>
            {entry.pages.map((page) => {
              const destination = firstPdfPage === null ? null : page + firstPdfPage - 1;
              const label = destination === null ? null : t(RSC.VIEWER_INDEX_TARGET_LABEL, { pdf: destination, book: page });
              return <Button key={page} size="small" variant="outlined" disabled={disabled || destination === null || destination > pageCount}
                title={label ?? undefined} aria-label={label ?? undefined} onClick={() => { if (destination !== null) onPage(destination); }}
                sx={{ minWidth: 36, px: 0.75, py: 0.125, fontVariantNumeric: 'tabular-nums' }}>
                {destination ?? page}
              </Button>;
            })}
            {onEdit && <IconButton size="small" disabled={disabled} title={t('edit')} aria-label={t('edit')} onClick={() => onEdit(entry)}>
              <EditOutlinedIcon fontSize="small" />
            </IconButton>}
          </Box>
        </Stack>)}
      </Box>
    </Box>)}
  </>;
});
