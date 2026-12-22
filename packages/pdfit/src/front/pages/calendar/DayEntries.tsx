import { Box, Stack, SvgIcon, Typography } from '@mui/material';
import AttachFile from '@mui/icons-material/AttachFile';
import MenuBook from '@mui/icons-material/MenuBookOutlined';
import { bookKey, type ReadingDay } from '../../../common/protocol/calendar/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { readingMinutes, type CalendarDay } from '../../model/calendar/day.js';
import { RSC } from './resource.js';

function MinuteClock() {
  return <SvgIcon sx={{ fontSize: 14 }} viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="10.3" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path d="M12 2v2.5M6.7 16v-6.8m0 2.5c0-3.6 5.3-3.6 5.3 0V16m0-4.3c0-3.6 5.3-3.6 5.3 0V16"
      fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
  </SvgIcon>;
}

function BookStats({ row }: { row: ReadingDay }) {
  const { t } = usePdfitI18n();
  const minutes = readingMinutes(row.elapsed);
  const labels = [t(RSC.CALENDAR_MINUTES_TEXT, { n: minutes }), t(RSC.CALENDAR_PAGES_TEXT, { n: row.pages.length }),
    t(RSC.CALENDAR_CLIPS_TEXT, { n: row.clips })].join(' · ');
  return <Box component="span" title={labels} aria-label={labels} role="img" dir="ltr" sx={{
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 'clamp(3px, 5cqw, 9px)', rowGap: '1px',
    fontSize: 10.5, fontVariantNumeric: 'tabular-nums', lineHeight: 1.35, color: 'text.secondary',
    '& > span': { display: 'inline-flex', alignItems: 'center', gap: '2px' },
  }}>
    <span><MinuteClock />{minutes}</span>
    <span><MenuBook sx={{ fontSize: 13 }} />{row.pages.length}</span>
    <span><AttachFile sx={{ fontSize: 13, transform: 'rotate(35deg)' }} />{row.clips}</span>
  </Box>;
}

export function DayEntries({ day }: { day: CalendarDay }) {
  const { t } = usePdfitI18n();
  return <>
    {day.history.map(row => {
      const goals = day.plans.filter(goal => goal.read === row);
      return <Box component="span" key={bookKey(row.book)} sx={{ display: 'block', minWidth: 0, containerType: 'inline-size' }}>
        <Stack component="span" direction="row" alignItems="center" gap={0.5}>
          <Typography component="span" noWrap title={row.book.filename} sx={{ flex: 1, fontSize: 11,
            lineHeight: 1.45, fontWeight: 500, color: 'primary.light', mb: '2px' }}>{row.book.filename}</Typography>
          {goals.map(({ plan, first, last, percent, complete }) => complete !== undefined &&
            <Box component="strong" key={plan.id} sx={{ fontSize: 10, color: 'success.light' }}
              title={t(RSC.CALENDAR_PAGES_TEXT, { n: first === last ? first : first + '–' + last })}>{percent}%</Box>)}
        </Stack>
        <BookStats row={row} />
      </Box>;
    })}
    {day.plans.filter(goal => !goal.read).map(({ plan, first, last, percent, complete }) =>
      <Box component="span" key={plan.id} title={plan.book.filename} sx={{ color: 'success.light', fontSize: 10.5 }}>
        <Typography component="span" noWrap sx={{ display: 'block', fontSize: 11 }}>{plan.book.filename}</Typography>
        {t(RSC.CALENDAR_PAGES_TEXT, { n: first === last ? first : first + '–' + last })}
        {complete !== undefined && <strong> {percent}%</strong>}
      </Box>)}
  </>;
}
