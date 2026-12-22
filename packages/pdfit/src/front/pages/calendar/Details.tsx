import { Box, Button, Divider, IconButton, LinearProgress, Stack, Tooltip, Typography } from '@mui/material';
import Add from '@mui/icons-material/Add';
import AccessTime from '@mui/icons-material/AccessTime';
import CheckCircle from '@mui/icons-material/CheckCircle';
import RemoveCircle from '@mui/icons-material/RemoveCircle';
import EditOutlined from '@mui/icons-material/EditOutlined';
import { bookKey, type ReadingBook, type ReadingDay } from '../../../common/protocol/calendar/index.js';
import { FREE_DRIVE_PATH, freeDriveBookPath, driveIdPattern } from '../../../common/protocol/free-drive/index.js';
import { foldersApi } from '../../api/folders.js';
import BookThumbnail from '../../components/BookThumbnail.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { accountScopedResourceUrl } from '../../model/browserAccount.js';
import { editor } from '../../model/calendar/index.js';
import { pageRanges, readingMinutes, type CalendarDay } from '../../model/calendar/day.js';
import { RSC } from './resource.js';

type Goal = CalendarDay['plans'][number];

function Cover({ book }: { book: ReadingBook }) {
  const { folder, filename, source, mountId } = book;
  const driveFileId = source.startsWith('drive:') ? source.slice(6) : undefined;
  const thumbnailUrl = !source ? foldersApi.localThumbnailUrl(folder, filename)
    : mountId && driveFileId && driveIdPattern.test(driveFileId)
      ? accountScopedResourceUrl(FREE_DRIVE_PATH + freeDriveBookPath(mountId, driveFileId) + '/cover')
      : foldersApi.thumbnailUrl(driveFileId);
  return <Box sx={{ width: '100%', aspectRatio: '3 / 4', borderRadius: 0.75, overflow: 'hidden', bgcolor: 'action.hover' }}>
    <BookThumbnail compact pending={false} book={{ folder, filename, driveFileId, thumbnailUrl,
      url: foldersApi.fileUrl(folder, filename, driveFileId), serverCover: true, previewDisabled: !thumbnailUrl }} />
  </Box>;
}

function Status({ complete, count }: { complete: boolean; count?: number }) {
  const { t } = usePdfitI18n();
  const label = t(complete ? RSC.CALENDAR_COMPLETE_LABEL : RSC.CALENDAR_INCOMPLETE_LABEL);
  const Icon = complete ? CheckCircle : RemoveCircle;
  return <Tooltip title={label}>
    <Box component="span" sx={{ display: 'inline-flex', gap: 0.45, alignItems: 'center', fontSize: 13,
      fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
      <Icon titleAccess={label} sx={{ color: complete ? 'success.light' : 'error.light', fontSize: 18 }} />
      {count}
    </Box>
  </Tooltip>;
}

function BookRow({ book, read, goal }: { book: ReadingBook; read?: ReadingDay; goal?: Goal }) {
  const { t } = usePdfitI18n();
  const visits = read?.visits.map(({ opened, elapsed }) => {
    const minutes = t(RSC.CALENDAR_MINUTES_TEXT, { n: readingMinutes(elapsed) });
    return opened ? opened + '(' + minutes + ')' : minutes;
  }).join('  ·  ') || '—';
  const pages = read ? t(RSC.CALENDAR_PAGES_TEXT, { n: pageRanges(read.pages) }) : '—';
  const range = goal && t(RSC.CALENDAR_PAGES_TEXT, { n: goal.first === goal.last ? goal.first : goal.first + '–' + goal.last });
  return <Box sx={{ display: 'grid', gridTemplateColumns: 'clamp(54px, 22%, 72px) minmax(0, 1fr)', gap: 1.5,
    alignItems: 'start', ...(goal && { p: 1.25, borderRadius: 1.5, border: 1, borderColor: 'divider', bgcolor: 'action.hover' }) }}>
    <Cover book={book} />
    <Stack gap={0.75} minWidth={0}>
      <Stack direction="row" alignItems="center" gap={0.5}>
        <Typography noWrap title={book.folder + ' / ' + book.filename} sx={{ fontSize: 13, fontWeight: 650, flex: 1 }}>{book.filename}</Typography>
        {goal && <IconButton size="small" aria-label={t('edit')} onClick={() => editor.begin(goal.plan)} sx={{ p: 0.25 }}>
          <EditOutlined sx={{ fontSize: 15 }} />
        </IconButton>}
      </Stack>
      <Stack direction="row" alignItems="center" gap={0.6} color="text.secondary">
        <AccessTime sx={{ fontSize: 14 }} />
        <Typography variant="caption" noWrap title={visits} sx={{ fontVariantNumeric: 'tabular-nums' }}>{visits}</Typography>
      </Stack>
      <Typography variant="caption" title={pages} sx={{ overflowWrap: 'anywhere', lineHeight: 1.5 }}>{pages}</Typography>
      {goal && <Stack direction="row" alignItems="center" gap={0.8} flexWrap="wrap" title={t(RSC.CALENDAR_PROGRESS_TEXT) + ' · ' + range}>
        <Typography variant="caption" color="text.secondary">{range}</Typography>
        <Typography variant="caption" fontWeight={700} dir="ltr">{goal.done}/{goal.target}</Typography>
        <LinearProgress aria-label={t(RSC.CALENDAR_PROGRESS_TEXT)} variant="determinate" color="success"
          value={goal.percent} sx={{ flex: 1, minWidth: 30, height: 5, borderRadius: 3 }} />
        {goal.complete !== undefined && <Status complete={goal.complete} />}
      </Stack>}
    </Stack>
  </Box>;
}

export function Details({ day }: { day: CalendarDay }) {
  const { language, t } = usePdfitI18n();
  return <Stack spacing={1.75} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper', minWidth: 0 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
      <Typography variant="h6" fontWeight={700} sx={{ fontSize: 18 }}>
        {new Date(day.date).toLocaleDateString(language, { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' })}
      </Typography>
      <Stack direction="row" gap={1.25}>
        <Status complete count={day.completed} />
        <Status complete={false} count={day.incomplete} />
      </Stack>
    </Stack>
    <Divider />
    {day.plans.map(goal => <BookRow key={goal.plan.id} book={goal.plan.book} read={goal.read} goal={goal} />)}
    {day.other.map(read => <BookRow key={bookKey(read.book)} book={read.book} read={read} />)}
    {!day.plans.length && !day.other.length && <Typography color="text.secondary" variant="body2">{t(RSC.CALENDAR_EMPTY_MESSAGE)}</Typography>}
    <Button variant="outlined" size="small" startIcon={<Add />} onClick={() => editor.begin()}>{t(RSC.CALENDAR_PLAN_BUTTON)}</Button>
  </Stack>;
}
