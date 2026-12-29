import { memo, useEffect, useMemo, useSyncExternalStore } from 'react';
import { Alert, Box, Button, ButtonBase, IconButton, LinearProgress, Stack, Typography } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import Add from '@mui/icons-material/Add';
import { DayEntries } from './DayEntries.js';
import { GoalCounts } from './GoalCounts.js';
import { Details } from './Details.js';
import { observeCalendar } from '../../model/calendar/changes.js';
import { dateAfter } from '../../../common/protocol/calendar/schedule.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { calendar, editor } from '../../model/calendar/index.js';
import { localDate } from '../../model/calendar/clock.js';
import { PlanDialog } from './PlanDialog.js';
import { RSC } from './resource.js';

const MemoDayEntries = memo(DayEntries);
const MemoGoalCounts = memo(GoalCounts);
const MemoPlanDialog = memo(PlanDialog);

function duration(ms: number, language: string) {
  const seconds = Math.floor(ms / 1000);
  const unit = (value: number, unit: string) => new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && unit(hours, 'hour'), minutes && unit(minutes, 'minute'),
    (!hours && (!minutes || seconds % 60)) && unit(seconds % 60, 'second')].filter(Boolean).join(' ');
}

const DayCell = memo(function DayCell({ date, number }: { date: string; number: number }) {
  const day = useSyncExternalStore(calendar.subscribe, () => calendar.getDay(date));
  const active = useSyncExternalStore(calendar.subscribe, () => date === calendar.selected);
  const today = useSyncExternalStore(calendar.subscribe, () => date === calendar.today);
  if (!day) return null;
  return <ButtonBase aria-pressed={active} aria-current={today ? 'date' : undefined}
    onClick={() => calendar.select(date)} sx={{ flexDirection: 'column', gap: 0.8, alignItems: 'stretch', justifyContent: 'start',
      textAlign: 'start', p: { xs: 0.35, sm: 0.9 }, minHeight: { xs: 74, sm: 'clamp(98px, 13vh, 150px)' },
      bgcolor: 'background.paper', outline: active ? '2px solid' : undefined, outlineOffset: -2, outlineColor: 'primary.main',
      '&:hover, &.Mui-focusVisible': { boxShadow: 'inset 0 0 0 2px currentColor' },
      '&::before': active ? { content: '""', position: 'absolute', inset: 0, bgcolor: 'primary.main', opacity: 0.08 } : {} }}>
    <Stack component="span" direction="row" alignItems="center" flexWrap="wrap" gap={0.4}>
      <Box component="span" sx={{ display: 'grid', placeItems: 'center', width: 25, height: 25, borderRadius: '50%', fontSize: 13, fontWeight: 600,
        ...(today && { bgcolor: 'primary.main', color: 'primary.contrastText' }) }}>{number}</Box>
      {day.percent !== undefined && day.plans.length > 1 && <Typography variant="caption" fontSize={10}>{day.percent}%</Typography>}
      <MemoGoalCounts day={day} compact />
    </Stack>
    <MemoDayEntries day={day} />
  </ButtonBase>;
});

const SelectedDay = memo(function SelectedDay() {
  const day = useSyncExternalStore(calendar.subscribe, calendar.getSelected);
  return day ? <Details day={day} /> : null;
});

function MonthSummary() {
  const { language, t } = usePdfitI18n();
  const { dates, books, elapsed } = useSyncExternalStore(calendar.subscribe, calendar.getSummary);
  if (!dates) return null;
  return <Typography variant="body2" color="text.secondary" sx={{ marginInlineStart: 'auto' }}>
    {t(RSC.CALENDAR_DAYS_TEXT, { n: dates })} · {t(RSC.CALENDAR_BOOKS_TEXT, { n: books })} · {duration(elapsed, language)}
  </Typography>;
}

export default function CalendarPage() {
  const { language, t } = usePdfitI18n();
  useSyncExternalStore(calendar.subscribe, calendar.getFrame);
  const { first, loaded, failed } = calendar;
  useEffect(() => observeCalendar(calendar), []);
  const month = new Date(first);
  const offset = month.getUTCDay();
  const length = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const weekdays = useMemo(() => Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2023, 0, 1 + i)).toLocaleDateString(language, { weekday: 'short', timeZone: 'UTC' })), [language]);
  const rtl = language === 'ar';
  return <Box sx={{ pt: { md: 1.5 }, pb: 4 }}>
    <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
      <Typography component="h1" variant="h5" fontWeight={700}>{t(RSC.CALENDAR_TITLE_TEXT)}</Typography>
      <Button variant="contained" startIcon={<Add />} onClick={() => editor.begin()}>{t(RSC.CALENDAR_PLAN_BUTTON)}</Button>
    </Stack>
    <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1} my={2}>
      <Typography variant="h6" fontWeight={600}>{month.toLocaleDateString(language, { year: 'numeric', month: 'long', timeZone: 'UTC' })}</Typography>
      <IconButton size="small" aria-label={t(RSC.CALENDAR_PREVIOUS_BUTTON)} onClick={() => calendar.shift(-1)}>{rtl ? <ChevronRight /> : <ChevronLeft />}</IconButton>
      <IconButton size="small" aria-label={t(RSC.CALENDAR_NEXT_BUTTON)} onClick={() => calendar.shift(1)}>{rtl ? <ChevronLeft /> : <ChevronRight />}</IconButton>
      <Button variant="outlined" size="small" color="inherit" onClick={() => calendar.select(localDate())}>{t(RSC.CALENDAR_TODAY_BUTTON)}</Button>
      {loaded && <MonthSummary />}
    </Stack>
    {failed && <Alert severity="error" action={<Button onClick={calendar.refresh}>{t('retry')}</Button>}>{t(RSC.CALENDAR_ERROR_ALERT)}</Alert>}
    {!loaded && !failed && <LinearProgress />}
    {loaded && <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', lg: 'minmax(0,1fr) minmax(296px,24%)' }, alignItems: 'start', gap: 2 }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gap: '1px', bgcolor: theme => theme.palette.mode === 'dark' ? 'grey.800' : 'grey.300', borderRadius: 2, overflow: 'hidden', border: 1, borderColor: 'divider' }}>
        {weekdays.map((day, i) => <Typography key={i} align="center" variant="body2" fontWeight={600}
          sx={{ bgcolor: 'background.paper', py: 1.25, color: i === 0 ? 'error.light' : i === 6 ? 'primary.light' : 'text.secondary' }}>{day}</Typography>)}
        {Array.from({ length: Math.ceil((length + offset) / 7) * 7 }, (_, i) => {
          const number = i - offset + 1;
          if (number < 1 || number > length) return <Box key={i} bgcolor="background.default" />;
          const date = dateAfter(first, number - 1);
          return <DayCell key={date} date={date} number={number} />;
        })}
      </Box>
      <SelectedDay />
    </Box>}
    <MemoPlanDialog weekdays={weekdays} />
  </Box>;
}
