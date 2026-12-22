import { useSyncExternalStore } from 'react';
import type { OutlineProgress } from '../../viewer/outlineModel.js';
import { Box, CircularProgress, Paper, Typography } from '@mui/material';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { OutlineStage, OutlineStageUpdate } from '../../../common/outlines/outlineProgress.js';
import { RSC } from './resource.js';

const stageLabel = {
  storage: RSC.VIEWER_OUTLINE_STORAGE_TEXT,
  openPdf: RSC.VIEWER_OUTLINE_OPEN_PDF_TEXT,
  embedded: RSC.VIEWER_OUTLINE_EMBEDDED_TEXT,
  isbn: RSC.VIEWER_OUTLINE_ISBN_TEXT,
  catalog: RSC.VIEWER_OUTLINE_CATALOG_TEXT,
  parse: RSC.VIEWER_OUTLINE_PARSE_TEXT,
  match: RSC.VIEWER_OUTLINE_MATCH_TEXT,
  save: RSC.VIEWER_OUTLINE_SAVE_TEXT,
} satisfies Record<OutlineStage, RSC>;

const statusLabel = {
  running: RSC.VIEWER_OUTLINE_RUNNING_STATUS,
  done: RSC.VIEWER_OUTLINE_DONE_STATUS,
  empty: RSC.VIEWER_OUTLINE_EMPTY_STATUS,
  partial: RSC.VIEWER_OUTLINE_PARTIAL_STATUS,
  failed: RSC.VIEWER_OUTLINE_FAILED_STATUS,
} satisfies Record<OutlineStageUpdate['status'], RSC>;

export function PdfOutlineProgress({ id, progress, linked, total, retained }: {
  id: string;
  progress: OutlineProgress;
  linked: number;
  total: number;
  retained: boolean;
}) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(progress.subscribe, progress.getVersion, progress.getVersion);
  const steps = Array.from(progress.steps.values());
  const saveFailed = steps.some(({ stage, status }) => stage === 'save' && status === 'failed');
  return <Paper id={id} component="section" aria-label={t(RSC.VIEWER_OUTLINE_SHOW_LOG_BUTTON)}
    aria-live="polite" data-testid="pdf-outline-progress" elevation={8} tabIndex={0} sx={{
      position: 'absolute', insetInline: 0, bottom: 0, zIndex: 1,
      boxSizing: 'border-box', maxHeight: '100%', overflowY: 'auto', overscrollBehavior: 'contain',
      px: 2, py: 1.25, borderTop: 1, borderColor: 'divider',
      borderEndStartRadius: 0, borderEndEndRadius: 0, bgcolor: 'background.paper',
    }}>
    <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.25 }}>
      {steps.map(({ stage, status, pages }) => (
        <Box component="li" key={stage} sx={{
          display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 1,
        }}>
          <Typography variant="caption">{t(stageLabel[stage])}</Typography>
          <Typography component="span" variant="caption" color={status === 'failed' ? 'error.main' : 'text.secondary'}
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontVariantNumeric: 'tabular-nums' }}>
            {status === 'running' && <CircularProgress size={10} aria-hidden />}
            {status === 'running' && pages ? t(RSC.VIEWER_OUTLINE_PAGES_CHECKED_STATUS, pages) : t(statusLabel[status])}
          </Typography>
        </Box>
      ))}
    </Box>
    {total > 0 && (
      <Typography component="p" variant="caption" color="text.secondary" sx={{ mt: 0.75 }}>
        {t(RSC.VIEWER_OUTLINE_LINKS_STATUS, { linked, total })}
      </Typography>
    )}
    {(retained || saveFailed) && (
      <Typography component="p" variant="caption" color="text.secondary" sx={{ mt: 0.5 }}>
        {t(retained ? RSC.VIEWER_OUTLINE_RETAINED_STATUS : RSC.VIEWER_OUTLINE_SAVE_FAILED_STATUS)}
      </Typography>
    )}
  </Paper>;
}
