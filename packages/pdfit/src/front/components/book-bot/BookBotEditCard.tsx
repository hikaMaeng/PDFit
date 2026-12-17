import { DismissibleAlert } from '../DismissibleAlert.js';
import { useSyncExternalStore } from 'react';
import { Box, Button, Link, Paper, Stack, Typography } from '@mui/material';
import type { BookBotTurn } from '../../../common/protocol/book-bot/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC as INDEX } from '../book-index/resource.js';
import type { BookBotSessionModel } from './sessionModel.js';
import { BOT } from './resource.js';

const labels = { comment: BOT.EDIT_COMMENT, outline: BOT.EDIT_OUTLINE, index: BOT.EDIT_INDEX, 'index-import': BOT.EDIT_INDEX,
  'index-reset': INDEX.VIEWER_INDEX_RESET_BUTTON,
  ocr: BOT.EDIT_OCR, clip: BOT.EDIT_CLIP, translation: BOT.EDIT_TRANSLATION, operation: BOT.BUTTON } as const;

export function BookBotEditCard({ turn, model, onPage }: {
  turn: BookBotTurn;
  model: BookBotSessionModel;
  onPage: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getControlsVersion, model.getControlsVersion);
  if (!turn.edit) return null;
  const { change, applied } = turn.edit;
  const viewerCommand = !!turn.edit.viewerRevision;
  const error = model.editErrors.get(turn.id);
  const page = 'page' in change ? change.page :
    change.kind === 'operation' && typeof change.operation.args.page === 'number' ? change.operation.args.page : null;
  return <Paper variant="outlined" sx={{ p: 1.25, width: '94%', boxSizing: 'border-box' }}>
    <Stack spacing={1}>
      <Stack direction="row" justifyContent="space-between" gap={1}>
        <Typography variant="subtitle2">{t(labels[change.kind])}</Typography>
        {page !== null && <Link component="button" variant="body2" onClick={() => onPage(page)}>{t(BOT.PAGE_NUMBER, { page })}</Link>}
      </Stack>
      <Box dir="auto" tabIndex={0} aria-label={t(labels[change.kind])}
        sx={{ maxHeight: 150, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '0.875rem', bgcolor: 'action.hover', borderRadius: 1, p: 1 }}>
        {change.kind === 'comment' && change.body}
        {change.kind === 'clip' && <Box sx={{ borderInlineStart: `3px solid ${change.borderColor}`, paddingInlineStart: 1 }}>
          {change.comment || change.borderColor}
        </Box>}
        {change.kind === 'translation' && change.markdown}
        {change.kind === 'operation' && <>{change.operation.domain} · {change.operation.action}</>}
        {change.kind === 'outline' && (change.entries.length ? change.entries.map(({ key, title, depth, page }) =>
          <Box key={key} sx={{ paddingInlineStart: `${Math.min(depth, 6) * 0.75}rem` }}>{title}{page === null ? '' : ` · ${page}`}</Box>) : t(BOT.EMPTY_OUTLINE))}
        {change.kind === 'index' && <>
          {change.term}{change.pages === null ? ` · ${t(BOT.REMOVE_INDEX)}` : ` · ${change.pages.join(', ')}`}
          {change.firstPdfPage !== undefined && <div>{t(BOT.INDEX_FIRST_PAGE, { page: change.firstPdfPage })}</div>}
        </>}
        {change.kind === 'index-import' && <>
          {change.firstPdfPage !== undefined && <div>{t(BOT.INDEX_FIRST_PAGE, { page: change.firstPdfPage })}</div>}
          {change.entries.map(entry => <div key={entry.term}>{entry.term} · {entry.pages.join(', ')}</div>)}
        </>}
        {change.kind === 'index-reset' && t(INDEX.VIEWER_INDEX_EMPTY_MESSAGE)}
        {change.kind === 'ocr' && <>
          {change.match !== undefined && <Box component="del" sx={{ display: 'block', color: 'error.main' }}>{change.match}</Box>}
          {change.text || t(BOT.EMPTY_OCR)}
        </>}
      </Box>
      {error && <DismissibleAlert severity="error">{t(error === 'conflict' ? BOT.EDIT_CONFLICT : BOT.EDIT_FAILED)}</DismissibleAlert>}
      {applied || (viewerCommand && model.viewerApplied(turn.id)) ? <Typography role="status" variant="body2" color="success.main">{t(BOT.APPLIED)}</Typography> :
        viewerCommand ? <Button size="small" disabled={model.phase !== 'ready' || model.applyingTurnId !== null}
          onClick={() => void model.executeViewerTurn(turn)}>{t(error ? 'retry' : BOT.APPLY)}</Button> : !turn.edit.savePending ?
        <Typography role="status" variant="body2" color="text.secondary">{t(BOT.TOOL_PREPARED)}</Typography> :
        <Button size="small" variant="contained" sx={{ alignSelf: 'start' }}
          disabled={model.phase !== 'ready' || model.readingImages || error === 'conflict'} onClick={() => void model.applyEdit(turn)}>
          {t(model.applyingTurnId === turn.id ? BOT.APPLYING : 'retry')}
        </Button>}
    </Stack>
  </Paper>;
}
