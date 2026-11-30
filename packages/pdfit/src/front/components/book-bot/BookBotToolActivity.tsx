import { useId } from 'react';
import { Box, ButtonBase, CircularProgress, Stack, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import BuildOutlinedIcon from '@mui/icons-material/BuildOutlined';
import type { BookBotToolActivity as Activity } from '../../../common/protocol/book-bot/toolActivity.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { getBookBotModel } from './model.js';
import { BOT } from './resource.js';

const statusLabels = {
  running: BOT.TOOL_RUNNING, done: BOT.TOOL_DONE, empty: BOT.TOOL_EMPTY, prepared: BOT.TOOL_PREPARED,
  failed: BOT.TOOL_FAILED, limited: BOT.TOOL_LIMITED, interrupted: BOT.TOOL_INTERRUPTED,
};

export function BookBotToolActivity({ model, turnId, calls, live = false }: {
  model: ReturnType<typeof getBookBotModel>;
  turnId: string;
  calls: Activity[];
  live?: boolean;
}) {
  const { t } = usePdfitI18n();
  const contentId = useId();
  const open = model.isToolActivityOpen(turnId, live);
  const running = live && calls.some(({ status }) => status === 'running');
  return <Box sx={{ alignSelf: 'start', width: 'min(100%, 420px)', border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden' }}>
    <ButtonBase aria-expanded={open} aria-controls={contentId} onClick={() => model.toggleToolActivity(turnId, live)}
      sx={{ width: '100%', display: 'flex', justifyContent: 'start', gap: 1, px: 1.25, py: 0.6, textAlign: 'start',
        color: 'text.secondary', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>
      <BuildOutlinedIcon sx={{ fontSize: 15 }} />
      <Typography variant="body2" sx={{ flex: 1 }}>{t(BOT.TOOL_ACTIVITY)} ({calls.length})</Typography>
      {running && <CircularProgress size={12} aria-hidden="true" />}
      <ExpandMoreIcon fontSize="small" sx={{ transform: open ? 'rotate(180deg)' : undefined }} />
    </ButtonBase>
    <Box id={contentId} hidden={!open}>
      <Box component="ol" aria-label={t(BOT.TOOL_ACTIVITY)} sx={{ listStyle: 'none', m: 0, px: 1.25, py: 0.25, borderTop: 1, borderColor: 'divider' }}>
        {calls.map((call) => {
          const status = call.status === 'running' && !live ? 'interrupted' : call.status;
          return <Stack component="li" key={call.step} direction="row" alignItems="baseline" justifyContent="space-between" gap={0.75}
            sx={{ py: 0.5, '& + &': { borderTop: 1, borderColor: 'divider' } }}>
            <Stack sx={{ minWidth: 0 }}>
              <Typography variant="caption" component={call.name === 'unknown' ? 'span' : 'code'} dir="ltr" sx={{ overflowWrap: 'anywhere' }}>
                {call.name === 'unknown' ? t(BOT.TOOL_UNKNOWN) : call.name}
              </Typography>
              {call.page !== undefined && <Typography variant="caption" color="text.secondary">{t(BOT.PAGE_NUMBER, { page: call.page })}</Typography>}
            </Stack>
            <Stack alignItems="end" sx={{ flexShrink: 0, maxWidth: '42%' }}>
              <Typography variant="caption" color={status === 'failed' ? 'error.main' : 'text.secondary'}>{t(statusLabels[status])}</Typography>
              {'resultCount' in call && call.resultCount !== undefined &&
                <Typography variant="caption" color="text.secondary">{t(BOT.TOOL_RESULTS, { count: call.resultCount })}</Typography>}
            </Stack>
          </Stack>;
        })}
      </Box>
    </Box>
  </Box>;
}
