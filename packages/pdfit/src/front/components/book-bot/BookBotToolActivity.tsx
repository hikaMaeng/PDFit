import { memo, type ReactNode } from 'react';
import { Box, CircularProgress, Stack, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import BuildOutlinedIcon from '@mui/icons-material/BuildOutlined';
import type { BookBotTranscriptPart } from '../../../common/protocol/book-bot/transcript.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { BOT } from './resource.js';

const statusLabels = {
  running: BOT.TOOL_RUNNING, done: BOT.TOOL_DONE, empty: BOT.TOOL_EMPTY, prepared: BOT.TOOL_PREPARED,
  failed: BOT.TOOL_FAILED, limited: BOT.TOOL_LIMITED, interrupted: BOT.TOOL_INTERRUPTED,
};

function TranscriptSection({ label, summary, children }: { label: string; summary: ReactNode; children: ReactNode }) {
  return <Box component="details" sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5,
    '&[open] .bot-disclosure-chevron': { transform: 'rotate(180deg)' } }}>
    <Box component="summary" aria-label={label} sx={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 0.75,
      listStyle: 'none', px: 1, py: 0.375, color: 'text.secondary', '&::-webkit-details-marker': { display: 'none' },
      '&:hover': { bgcolor: 'action.hover' }, '&:focus-visible': { outlineOffset: -2 } }}>
      {summary}
      <ExpandMoreIcon className="bot-disclosure-chevron" aria-hidden="true" sx={{ fontSize: 16, marginInlineStart: 'auto' }} />
    </Box>
    <Stack gap={0.75} sx={{ borderTop: 1, borderColor: 'divider', px: 1, py: 0.75 }}>{children}</Stack>
  </Box>;
}

const plainTextSx = { m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflowY: 'auto' } as const;

export const BookBotToolActivity = memo(function BookBotToolActivity({ call, live }: {
  call: Extract<BookBotTranscriptPart, { kind: 'tool' }>; live: boolean;
}) {
  const { t } = usePdfitI18n();
  const name = call.name === 'unknown' ? t(BOT.TOOL_UNKNOWN) : call.name;
  const status = !live && (!call.status || call.status === 'running') ? 'interrupted' : call.status;
  const label = status === 'limited' && call.result === '{"error":"tool_limit"}' ? BOT.TOOL_CALL_LIMIT : status && statusLabels[status];
  return <TranscriptSection label={name} summary={<>
    <BuildOutlinedIcon aria-hidden="true" sx={{ fontSize: 14, flexShrink: 0 }} />
    <Typography component="code" dir="ltr" variant="caption" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
    {call.page !== undefined && <Typography variant="caption">{t(BOT.PAGE_NUMBER, { page: call.page })}</Typography>}
    {status === 'running' && <CircularProgress size={11} aria-hidden="true" />}
    {label && <Typography variant="caption" color={status === 'failed' ? 'error.main' : 'text.secondary'}>{t(label)}</Typography>}
    {call.resultCount !== undefined && <Typography variant="caption">{t(BOT.TOOL_RESULTS, { count: call.resultCount })}</Typography>}
  </>}>
    {([[BOT.TOOL_ARGUMENTS, call.arguments], [BOT.TOOL_RESPONSE, call.result]] as const).map(([label, value]) => <Box key={label}>
      <Typography component="h3" variant="caption" fontWeight={600} color="text.secondary">{t(label)}</Typography>
      {value !== undefined && value.length > 0
        ? <Box component="pre" dir="auto" sx={{ ...plainTextSx, fontSize: '0.75rem' }}>{value}</Box>
        : <Typography variant="caption" color="text.secondary">{t(status === 'running' && label === BOT.TOOL_RESPONSE ? BOT.TOOL_RUNNING : BOT.TOOL_NO_DETAIL)}</Typography>}
    </Box>)}
  </TranscriptSection>;
});

export function BookBotThinking({ text }: { text: string }) {
  const { t } = usePdfitI18n();
  const label = t(BOT.THINK_SECTION);
  return <TranscriptSection label={label} summary={<Typography variant="caption">{label}</Typography>}>
    <Box dir="auto" sx={{ ...plainTextSx, typography: 'caption', color: 'text.secondary' }}>{text}</Box>
  </TranscriptSection>;
}
