import { Attachments } from './attachments/Attachments.js';
import { memo, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Artifact } from './artifacts.js';
import { CopyButton } from './CopyButton.js';
import { failureDetails, type BotText } from './messages.js';
import { citationMarkdown, internalHref, pageFromHref } from './links.js';
import type { ReplyModel, TranscriptModel } from './model/Conversation.js';

export const Transcript = memo(function Transcript({ model, t, onPage }: {
  model: TranscriptModel; t: BotText; onPage: (page: number) => void;
}) {
  useSyncExternalStore(model.rows.subscribe, model.rows.getVersion, model.rows.getVersion);
  return <Stack spacing={2}>{model.rows.value.map(row =>
    <Reply key={row.value.id} row={row} t={t} onPage={onPage} />)}</Stack>;
});

const Reply = memo(function Reply({ row, t, onPage }: { row: ReplyModel; t: BotText; onPage: (page: number) => void; }) {
  useSyncExternalStore(row.subscribe, row.getVersion, row.getVersion);
  const turn = row.value;
  const question = turn.question === '첨부 이미지' ? t.imageAttachment : turn.question;
  const canCopyAnswer = (turn.status === 'complete' || turn.status === 'incomplete') && !!turn.answer.trim();
  return <Stack spacing={1.25}>
    <Attachments t={t} images={turn.images} uploads={turn.uploads} />
    <Paper elevation={0} sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.5, pl: 1.5, pr: 0.75, py: 1, bgcolor: 'action.selected' }}>
      <Typography variant="body2" fontWeight={500} sx={{ flex: 1, minWidth: 0, py: 0.5, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{question}</Typography>
      <CopyButton text={question} label={t.copyQuestion} t={t} />
    </Paper>
    {turn.steps.length > 0 && <Box component="details" open={turn.status === 'running' || turn.status === 'incomplete'} sx={{ color: 'text.secondary', fontSize: 13 }}>
      <summary>{t.actions(turn.steps.length)} · {t.status[turn.status]}</summary>
      <Stack component="ul" spacing={0.5} sx={{ pl: 2.5, mb: 0.5 }}>{turn.steps.map(step => <Box component="li" key={step.id}>
        <Typography variant="body2">{step.label} · {step.recovered ? t.resolution[step.recovered] : step.partial ? t.partial : t.status[step.status]}</Typography>{!step.recovered && step.message && <Typography variant="caption">{step.message}</Typography>}
      </Box>)}</Stack>
    </Box>}
    {turn.answer && <Box sx={{ fontSize: '0.9rem', overflowWrap: 'anywhere', '& pre': { overflow: 'auto', bgcolor: 'action.hover', p: 1 }, '& table': { borderCollapse: 'collapse', width: '100%', fontSize: '0.85rem' }, '& td, & th': { p: 0.5, border: '1px solid', borderColor: 'divider' }, '& p': { mt: 0, mb: 1 } }}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ img: () => null, a: ({ href, children }) => {
        const page = pageFromHref(href);
        if (page) return <Button size="small" sx={{ textTransform: 'none', p: 0, minWidth: 0, verticalAlign: 'baseline' }} title={t.goToPage(page)} onClick={() => onPage(page)}>{children}</Button>;
        if (internalHref(href)) return <a href={href}>{children}</a>;
        return href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
      } }}>{citationMarkdown(turn.answer)}</ReactMarkdown>
    </Box>}
    {turn.artifacts.map(artifact => <Artifact key={artifact.id} artifact={artifact} />)}
    {(turn.executionMode === 'direct' || !!turn.rounds?.length || canCopyAnswer) && <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
      {turn.executionMode === 'direct' && <Typography variant="caption" color="text.secondary" sx={{ lineHeight: '26px' }}>{t.direct}</Typography>}
      {!!turn.rounds?.length && <Box component="details" sx={{ minWidth: 0, fontSize: 12, color: 'text.secondary', '& summary': { lineHeight: '26px' } }}>
        <summary>{t.rounds(turn.rounds.length, (turn.rounds.reduce((sum, round) => sum + round.elapsedMs, 0) / 1000).toFixed(1))}</summary>
        {turn.rounds.map(round => <Typography key={round.number} variant="caption" component="div" sx={{ overflowWrap: 'anywhere' }}>
          #{round.number} · {(round.elapsedMs / 1000).toFixed(1)}초{round.queueMs !== undefined ? ` · 대기 ${(round.queueMs / 1000).toFixed(1)}초` : ''}
          {round.firstTokenMs !== undefined ? ` · 첫 토큰 ${(round.firstTokenMs / 1000).toFixed(1)}초` : ''}
          {round.promptTokens !== undefined ? ` · 입력 ${round.promptTokens.toLocaleString()} 토큰` : ''}
          {round.cachedTokens !== undefined ? ` · 캐시 적중 ${round.cachedTokens.toLocaleString()}${round.promptTokens ? ` (${(100 * round.cachedTokens / round.promptTokens).toFixed(1)}%)` : ''}` : ' · 캐시 사용량 미보고'}
          {round.backend ? ` · ${round.backend}` : ''}
          {round.model ? ` · ${round.model}` : ''}
          {round.affinity !== undefined ? ` · 릴레이 세션 ${round.affinity ? '지정' : '미지정'}` : ''}
          {round.relayRef ? ` · 세션 지문 ${round.relayRef}` : ''}
        {round.sharedPrefixCharacters !== undefined ? ` · 동일 입력 접두사 ${round.sharedPrefixCharacters.toLocaleString()}자(로컬 비교)` : ''}
        </Typography>)}
      </Box>}
      {canCopyAnswer && <CopyButton text={turn.answer} label={t.copyAnswer} t={t} />}
    </Box>}
    {turn.status !== 'complete' && turn.status !== 'running' && <Alert severity={turn.status === 'failed' ? 'error' : 'warning'} sx={{ overflowWrap: 'anywhere' }}>
      <Typography variant="body2" fontWeight={600}>{t.status[turn.status]}</Typography>
      {turn.status !== 'cancelled' && <>
        {failureDetails(turn, t).map(line => <Typography key={line} variant="body2">{line}</Typography>)}
        <Typography variant="caption">{t.reference(turn.id.slice(0, 8))}</Typography>
      </>}
    </Alert>}
  </Stack>;
});
