import { Box, Stack, Tooltip } from '@mui/material';
import CheckCircle from '@mui/icons-material/CheckCircle';
import RemoveCircle from '@mui/icons-material/RemoveCircle';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { CalendarDay } from '../../model/calendar/day.js';
import { RSC } from './resource.js';

export function Status({ complete, count, compact }: { complete: boolean; count?: number; compact?: boolean }) {
  const { t } = usePdfitI18n();
  const label = t(complete ? RSC.CALENDAR_COMPLETE_LABEL : RSC.CALENDAR_INCOMPLETE_LABEL);
  const Icon = complete ? CheckCircle : RemoveCircle;
  return <Tooltip title={label}>
    <Box component="span" sx={{ display: 'inline-flex', gap: compact ? '2px' : 0.45, alignItems: 'center',
      fontSize: compact ? 11 : 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
      <Icon titleAccess={label} sx={{ color: complete ? 'success.light' : 'error.light', fontSize: compact ? 14 : 18 }} />
      {count}
    </Box>
  </Tooltip>;
}

export function GoalCounts({ day, compact }: { day: CalendarDay; compact?: boolean }) {
  return <Stack component="span" direction="row" gap={compact ? 0.75 : 1.25}
    sx={compact ? { marginInlineStart: 'auto', flexWrap: 'wrap', justifyContent: 'end',
      opacity: day.plans.length || day.history.length ? 1 : 0.55 } : undefined}>
    <Status complete count={day.completed} compact={compact} />
    <Status complete={false} count={day.incomplete} compact={compact} />
  </Stack>;
}
