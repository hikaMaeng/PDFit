import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Box, Button, ButtonBase, Divider, IconButton, LinearProgress, Stack, Typography } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import Add from '@mui/icons-material/Add';
import MenuBook from '@mui/icons-material/MenuBookOutlined';
import { bookKey, type CalendarMonth } from '../../../common/protocol/calendar/index.js';
import { assignment, dateAfter } from '../../../common/protocol/calendar/schedule.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { calendar, editor } from '../../model/calendar/index.js';
import { localDate } from '../../model/calendar/clock.js';
import { PlanDialog } from './PlanDialog.js';
import { RSC } from './resource.js';

function duration(ms: number, language: string) {
  const seconds = Math.floor(ms / 1000);
  const unit = (value: number, unit: string) => new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && unit(hours, 'hour'), minutes && unit(minutes, 'minute'),
    (!hours && (!minutes || seconds % 60)) && unit(seconds % 60, 'second')].filter(Boolean).join(' ');
}

function ranges(pages: number[]) {
  const result: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i];
    while (pages[i + 1] === pages[i] + 1) i++;
    result.push(first === pages[i] ? String(first) : first + '–' + pages[i]);
  }
  return result.join(', ');
}

function dayInfo(date: string, data: CalendarMonth) {
  const history = data.history.filter(row => row.date === date);
  const plans = data.plans.flatMap(plan => {
    const progress = assignment(plan, date, history);
    return progress ? [{ plan, ...progress }] : [];
  });
  const elapsed = history.reduce((sum, row) => sum + row.elapsed, 0);
  const target = plans.reduce((sum, item) => sum + item.target, 0);
  const done = plans.reduce((sum, item) => sum + item.done, 0);
  return { date, history, plans, elapsed, percent: target ? Math.floor(100 * done / target) : undefined };
}

function Details({ day, today }: { day: ReturnType<typeof dayInfo>; today: string }) {
  const { language, t } = usePdfitI18n();
  return <Stack spacing={2} sx={{ p: 2.25, border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper', minWidth: 0, overflowWrap: 'anywhere' }}>
    <Typography variant="h6" fontWeight={700}>{new Date(day.date).toLocaleDateString(language, { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' })}</Typography>
    <Divider />
    <Typography variant="subtitle2" color="primary.light">{t(RSC.CALENDAR_HISTORY_TEXT)}</Typography>
    {!day.history.length && <Typography color="text.secondary" variant="body2">{t(RSC.CALENDAR_EMPTY_MESSAGE)}</Typography>}
    {day.history.map(row => <Box key={bookKey(row.book)}>
      <Typography variant="body2" fontWeight={600}>{row.book.filename}</Typography>
      <Typography variant="caption" color="text.secondary">{row.book.folder}</Typography>
      <Typography variant="body2" mt={0.5}>{duration(row.elapsed, language)} · {t(RSC.CALENDAR_PAGES_TEXT, { n: row.pages.length })}</Typography>
      <Typography variant="body2" color="text.secondary">{t(RSC.CALENDAR_PAGES_TEXT, { n: ranges(row.pages) })}</Typography>
    </Box>)}
    <Divider />
    <Typography variant="subtitle2" color="success.light">{t(RSC.CALENDAR_PLAN_BUTTON)}</Typography>
    {day.plans.map(({ plan, first, last, done, target, percent }) => <Box key={plan.id}>
      <Typography variant="body2" fontWeight={600}>{plan.book.filename}</Typography>
      <Typography variant="caption" color="text.secondary">{plan.book.folder}</Typography>
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Typography variant="body2">{t(RSC.CALENDAR_PAGES_TEXT, { n: first === last ? first : first + '–' + last })}</Typography>
        <Button size="small" onClick={() => editor.begin(plan)}>{t('edit')}</Button>
      </Stack>
      {day.date <= today && <>
        <LinearProgress aria-label={t(RSC.CALENDAR_PROGRESS_TEXT)} variant="determinate" color="success" value={percent} sx={{ my: 0.75, borderRadius: 2 }} />
        <Typography variant="caption">{t(RSC.CALENDAR_PROGRESS_TEXT)} · {done}/{target} · {percent}%</Typography>
      </>}
    </Box>)}
    <Button variant="outlined" size="small" startIcon={<Add />} onClick={() => editor.begin()}>{t(RSC.CALENDAR_PLAN_BUTTON)}</Button>
  </Stack>;
}

export default function CalendarPage() {
  const { language, t } = usePdfitI18n();
  useSyncExternalStore(calendar.subscribe, calendar.getVersion);
  const { first, today, selected, data } = calendar;
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void calendar.refresh(); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 30000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const month = new Date(first);
  const offset = month.getUTCDay();
  const length = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2023, 0, 1 + i)).toLocaleDateString(language, { weekday: 'short', timeZone: 'UTC' }));
  const history = data?.history ?? [];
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
      {!!history.length && <Typography variant="body2" color="text.secondary" sx={{ marginInlineStart: 'auto' }}>
        {t(RSC.CALENDAR_DAYS_TEXT, { n: new Set(history.map(h => h.date)).size })} · {t(RSC.CALENDAR_BOOKS_TEXT, { n: new Set(history.map(h => bookKey(h.book))).size })} · {duration(history.reduce((n, h) => n + h.elapsed, 0), language)}
      </Typography>}
    </Stack>
    {calendar.failed && <Alert severity="error" action={<Button onClick={calendar.refresh}>{t('retry')}</Button>}>{t(RSC.CALENDAR_ERROR_ALERT)}</Alert>}
    {!data && !calendar.failed && <LinearProgress />}
    {data && <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', lg: 'minmax(0,1fr) minmax(260px,24%)' }, alignItems: 'start', gap: 2 }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gap: '1px', bgcolor: theme => theme.palette.mode === 'dark' ? 'grey.800' : 'grey.300', borderRadius: 2, overflow: 'hidden', border: 1, borderColor: 'divider' }}>
        {weekdays.map((day, i) => <Typography key={i} align="center" variant="body2" fontWeight={600}
          sx={{ bgcolor: 'background.paper', py: 1.25, color: i === 0 ? 'error.light' : i === 6 ? 'primary.light' : 'text.secondary' }}>{day}</Typography>)}
        {Array.from({ length: Math.ceil((length + offset) / 7) * 7 }, (_, i) => {
          const number = i - offset + 1;
          if (number < 1 || number > length) return <Box key={i} bgcolor="background.default" />;
          const date = dateAfter(first, number - 1);
          const { history, plans, elapsed, percent } = dayInfo(date, data);
          const active = date === selected;
          const extra = plans.length + history.length - Number(!!plans.length) - Number(!!history.length);
          return <ButtonBase key={i} aria-pressed={active} aria-current={date === today ? 'date' : undefined}
            onClick={() => calendar.select(date)} sx={{ flexDirection: 'column', gap: 0.4, alignItems: 'stretch', justifyContent: 'start',
              textAlign: 'start', p: { xs: 0.5, sm: 1 }, minHeight: { xs: 74, sm: 'clamp(98px, 13vh, 150px)' },
              bgcolor: 'background.paper', outline: active ? '2px solid' : undefined, outlineOffset: -2, outlineColor: 'primary.main',
              '&:hover, &.Mui-focusVisible': { boxShadow: 'inset 0 0 0 2px currentColor' },
              '&::before': active ? { content: '""', position: 'absolute', inset: 0, bgcolor: 'primary.main', opacity: 0.08 } : {} }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Box component="span" sx={{ display: 'grid', placeItems: 'center', width: 25, height: 25, borderRadius: '50%', fontSize: 13, fontWeight: 600,
                ...(date === today && { bgcolor: 'primary.main', color: 'primary.contrastText' }) }}>{number}</Box>
              {extra > 0 && <Typography variant="caption">+{extra}</Typography>}
            </Stack>
            {!!history.length && <Typography noWrap variant="caption" color="primary.light" title={history[0].book.filename}>
              <MenuBook sx={{ fontSize: 14, verticalAlign: 'middle', marginInlineEnd: 0.5, display: { xs: 'none', sm: 'inline' } }} />
              {duration(elapsed, language)}
              <Box component="span" sx={{ display: { xs: 'none', sm: 'block' }, overflow: 'hidden', textOverflow: 'ellipsis' }}>{history[0].book.filename}</Box>
            </Typography>}
            {!!plans.length && <Box sx={{ mt: 'auto', color: 'success.light', fontSize: 12 }}>
              <Typography variant="caption" noWrap title={plans[0].plan.book.filename} sx={{ display: { xs: 'none', sm: 'block' } }}>{plans[0].plan.book.filename}</Typography>
              <Stack direction="row" alignItems="center" gap={0.5}>
                <Box component="span" sx={{ display: date > today ? 'block' : { xs: 'none', sm: 'block' }, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t(RSC.CALENDAR_PAGES_TEXT, { n: plans[0].first === plans[0].last ? plans[0].first : plans[0].first + '–' + plans[0].last })}
                </Box>
                {date <= today && <Box component="span" sx={{ marginInlineStart: 'auto', fontWeight: 700 }}>{percent}%</Box>}
              </Stack>
            </Box>}
          </ButtonBase>;
        })}
      </Box>
      <Details day={dayInfo(selected, data)} today={today} />
    </Box>}
    <PlanDialog weekdays={weekdays} />
  </Box>;
}
