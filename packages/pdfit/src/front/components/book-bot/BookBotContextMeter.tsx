import { memo, useSyncExternalStore } from 'react';
import { Box, Tooltip } from '@mui/material';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { BookBotSessionModel } from './sessionModel.js';
import { BOT } from './resource.js';

const titles = {
  model: BOT.CONTEXT_LAST,
  estimate: BOT.CONTEXT_ESTIMATE,
  history: BOT.CONTEXT_HISTORY,
  empty: BOT.CONTEXT,
};

export const BookBotContextMeter = memo(function BookBotContextMeter({ model }: { model: BookBotSessionModel }) {
  const usage = useSyncExternalStore(model.subscribe, model.getUsage, model.getUsage);
  const { t, language } = usePdfitI18n();
  if (!usage) return null;

  const ratio = Math.min(1, usage.used / usage.limit);
  const rounded = Math.round(ratio * 1000) / 1000;
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
  const tokens = new Intl.NumberFormat(language);
  const title = t(titles[usage.source]);
  const summary = t(BOT.CONTEXT_PERCENT, { used: percent.format(rounded), left: percent.format(1 - rounded) });
  const counts = t(BOT.CONTEXT_COUNT, { used: tokens.format(usage.used), limit: tokens.format(usage.limit) });
  const left = t(BOT.CONTEXT_LEFT, { left: tokens.format(Math.max(0, usage.limit - usage.used)) });

  return <Tooltip placement="top" arrow title={
    <Box sx={{ textAlign: 'center', px: 0.5, py: 0.25, fontSize: 12, lineHeight: 1.55, fontVariantNumeric: 'tabular-nums' }}>
      <Box sx={{ opacity: 0.85 }}>{title}</Box>
      <Box sx={{ fontWeight: 600 }}>{summary}</Box>
      <div>{counts}</div>
      <div>{left}</div>
    </Box>
  }>
    <Box component="span" tabIndex={0} role="img" aria-label={[title, summary, counts, left].join(', ')}
      sx={{ width: 32, height: 22, display: 'grid', placeItems: 'center', cursor: 'help', borderRadius: 1,
        color: ratio >= 0.95 ? 'error.main' : ratio >= 0.8 ? 'warning.main' : 'text.secondary',
        '&:focus-visible': { outline: '2px solid currentColor' } }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
        <circle cx="8" cy="8" r="6" opacity="0.25" />
        <circle cx="8" cy="8" r="6" pathLength="1" strokeDasharray={ratio + ' 1'} transform="rotate(-90 8 8)" />
      </svg>
    </Box>
  </Tooltip>;
});
