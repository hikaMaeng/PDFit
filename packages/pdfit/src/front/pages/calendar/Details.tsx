import { memo, useSyncExternalStore, type MouseEvent } from 'react';
import { Box, Button, Divider, IconButton, LinearProgress, Stack, Typography } from '@mui/material';
import Add from '@mui/icons-material/Add';
import AccessTime from '@mui/icons-material/AccessTime';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { GoalCounts, Status } from './GoalCounts.js';
import EditOutlined from '@mui/icons-material/EditOutlined';
import { bookKey, type ReadingBook, type ReadingDay } from '../../../common/protocol/calendar/index.js';
import { FREE_DRIVE_PATH, freeDriveBookPath, driveIdPattern } from '../../../common/protocol/free-drive/index.js';
import { foldersApi } from '../../api/folders.js';
import BookThumbnail from '../../components/BookThumbnail.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { accountScopedResourceUrl } from '../../model/browserAccount.js';
import { editor, visitEditor } from '../../model/calendar/index.js';
import { sameSnapshot } from '../../model/sameSnapshot.js';
import { readingBookLink } from '../../model/calendar/bookLink.js';
import { pageRanges, readingMinutes, type CalendarDay } from '../../model/calendar/day.js';
import { openViewer } from '../../viewer/openViewer.js';
import { RSC } from './resource.js';

type Goal = CalendarDay['plans'][number];

const Cover = memo(function Cover({ book }: { book: ReadingBook }) {
  const { folder, filename, source, mountId } = book;
  if (source.startsWith('deleted:')) return null;
  const driveFileId = source.startsWith('drive:') ? source.slice(6) : undefined;
  const thumbnailUrl = !source ? foldersApi.localThumbnailUrl(folder, filename)
    : mountId && driveFileId && driveIdPattern.test(driveFileId)
      ? accountScopedResourceUrl(FREE_DRIVE_PATH + freeDriveBookPath(mountId, driveFileId) + '/cover')
      : foldersApi.thumbnailUrl(driveFileId);
  return <Box sx={{ width: '100%', aspectRatio: '3 / 4', borderRadius: 0.75, overflow: 'hidden', bgcolor: 'action.hover' }}>
    <BookThumbnail compact pending={false} book={{ folder, filename, driveFileId, thumbnailUrl,
      url: foldersApi.fileUrl(folder, filename, driveFileId), serverCover: true, previewDisabled: !thumbnailUrl }} />
  </Box>;
}, (before, after) => sameSnapshot(before.book, after.book));

/** The cover and the title open the book the way its library card does. */
function bookAnchor(book: ReadingBook) {
  if (book.source.startsWith('deleted:')) return { 'aria-disabled': true };
  const { href, request } = readingBookLink(book);
  if (!request) return { href, target: '_blank', rel: 'noopener' };
  return { href, onClick: (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openViewer(request);
  } };
}

function VisitTimes({ read }: { read?: ReadingDay }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(visitEditor.subscribe, visitEditor.getVersion);
  const visits = read?.visits.map(({ opened, elapsed }) => {
    const minutes = t(RSC.CALENDAR_MINUTES_TEXT, { n: readingMinutes(elapsed) });
    return (opened ?? t(RSC.CALENDAR_UNKNOWN_OPENING_TEXT)) + '(' + minutes + ')';
  }) ?? [];
  const text = visits.join(' · ') || '—';
  const line = <Typography variant="caption" noWrap title={text}
    sx={{ fontVariantNumeric: 'tabular-nums', 'details[open] &': { display: 'none' } }}>{text}</Typography>;
  return <Stack direction="row" alignItems="baseline" gap={0.6} color="text.secondary">
    <AccessTime sx={{ fontSize: 14, alignSelf: 'flex-start', mt: '3px' }} />
    {!read || (visits.length < 2 && !read.visits[0]?.undo) ? line : <Box component="details" sx={{ minWidth: 0, flex: 1,
      '& summary': { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 0.4 },
      '& summary::-webkit-details-marker': { display: 'none' },
      '&[open] summary svg': { transform: 'rotate(180deg)' },
    }}>
      <summary>
        {line}
        <Typography variant="caption" sx={{ display: 'none', 'details[open] &': { display: 'block' },
          fontVariantNumeric: 'tabular-nums' }}>{t(RSC.CALENDAR_MINUTES_TEXT, { n: readingMinutes(read.elapsed) })}</Typography>
        <ExpandMore sx={{ fontSize: 15, alignSelf: 'flex-start', mt: '2px' }} />
      </summary>
      {read.visits.map(({ merge, undo }, i) => <Stack key={i} direction="row" alignItems="center" flexWrap="wrap" columnGap={0.75}>
        <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums' }}>{visits[i]}</Typography>
        {merge && <Button size="small" disabled={visitEditor.saving} sx={{ minWidth: 0, fontSize: 12, p: 0.25 }}
          onClick={() => void visitEditor.merge(read.date, merge)}>{t(RSC.CALENDAR_MERGE_BUTTON)}</Button>}
        {undo && <Button size="small" color="inherit" disabled={visitEditor.saving} sx={{ minWidth: 0, fontSize: 12, p: 0.25 }}
          onClick={() => void visitEditor.merge(read.date, undo, true)}>{t(RSC.CALENDAR_UNDO_BUTTON)}</Button>}
        {visitEditor.failed && (visitEditor.failed === merge?.current || visitEditor.failed === undo?.current) &&
          <Typography role="alert" variant="caption" color="error">{t(RSC.CALENDAR_ERROR_ALERT)}</Typography>}
      </Stack>)}
    </Box>}
  </Stack>;
}

const BookRow = memo(function BookRow({ book, read, goal }: { book: ReadingBook; read?: ReadingDay; goal?: Goal }) {
  const { t } = usePdfitI18n();
  const pages = read ? t(RSC.CALENDAR_PAGES_TEXT, { n: pageRanges(read.pages) }) : '—';
  const range = goal && t(RSC.CALENDAR_PAGES_TEXT, { n: goal.first === goal.last ? goal.first : goal.first + '–' + goal.last });
  const anchor = bookAnchor(book);
  return <Box data-testid="calendar-book-row" sx={{ display: 'grid', gridTemplateColumns: 'clamp(54px, 22%, 72px) minmax(0, 1fr)', gap: 1.5,
    alignItems: 'start', ...(goal && { p: 1.25, borderRadius: 1.5, border: 1, borderColor: 'divider', bgcolor: 'action.hover' }) }}>
    <Box component="a" {...anchor} aria-label={book.filename} draggable={false} data-testid="calendar-book-cover"
      sx={{ display: 'block', color: 'inherit', textDecoration: 'none', borderRadius: 0.75 }}>
      <Cover book={book} />
    </Box>
    <Stack gap={0.75} minWidth={0}>
      <Stack direction="row" alignItems="center" gap={0.5}>
        <Typography component="a" {...anchor} noWrap translate="no" data-testid="calendar-book-title" title={book.folder + ' / ' + book.filename}
          sx={{ fontSize: 13, fontWeight: 650, flex: 1, minWidth: 0, color: 'inherit', textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>{book.filename}</Typography>
        {goal && <IconButton size="small" aria-label={t('edit')} onClick={() => editor.begin(goal.plan)} sx={{ p: 0.25 }}>
          <EditOutlined sx={{ fontSize: 15 }} />
        </IconButton>}
      </Stack>
      <VisitTimes read={read} />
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
}, (before, after) => sameSnapshot(before, after));

export function Details({ day }: { day: CalendarDay }) {
  const { language, t } = usePdfitI18n();
  return <Stack spacing={1.75} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper', minWidth: 0 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
      <Typography variant="h6" fontWeight={700} sx={{ fontSize: 18 }}>
        {new Date(day.date).toLocaleDateString(language, { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' })}
      </Typography>
      <GoalCounts day={day} />
    </Stack>
    <Divider />
    {day.plans.map(goal => <BookRow key={goal.plan.id} book={goal.plan.book} read={goal.read} goal={goal} />)}
    {day.other.map(read => <BookRow key={bookKey(read.book)} book={read.book} read={read} />)}
    {!day.plans.length && !day.other.length && <Typography color="text.secondary" variant="body2">{t(RSC.CALENDAR_EMPTY_MESSAGE)}</Typography>}
    <Button variant="outlined" size="small" startIcon={<Add />} onClick={() => editor.begin()}>{t(RSC.CALENDAR_PLAN_BUTTON)}</Button>
  </Stack>;
}
