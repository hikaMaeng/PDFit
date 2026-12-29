import { ROBO_KINDS } from '../../../../common/protocol/book-bot/robo.js';
import { Alert, Box, Button, Chip, CircularProgress, IconButton, TextField, Typography } from '@mui/material';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import EditOutlined from '@mui/icons-material/EditOutlined';
import { memo, useId, useState, useSyncExternalStore } from 'react';
import {
  ROBO_GUIDE_LIMIT, ROBO_GUIDE_TARGETS, type RoboGuide, type RoboGuideInput, type RoboGuideScope,
} from '../../../../common/protocol/book-bot/roboFeedback.js';
import type { CommentBook } from '../../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../../i18n/usePdfitI18n.js';
import type { RoboCardModel } from '../../../model/roboCard.js';
import { ViewerPopupFrame } from '../../viewer-popup/ViewerPopupFrame.js';
import { ViewerPopupRefreshButton } from '../../viewer-popup/ViewerPopupRefreshButton.js';
import type { RoboModel } from './model.js';
import { ROBO, ROBO_DEPTH, ROBO_LENGTH, ROBO_AUTHOR, ROBO_FAILURE, ROBO_FORM, ROBO_LEVEL, ROBO_TARGET } from './resource.js';

const SCOPES: readonly RoboGuideScope[] = ['book', 'reader'];
const blank: RoboGuideInput = { do: '', when: 'all', scope: 'book' };

const GuideForm = memo(function GuideForm({ card, guide, onDone }: { card: RoboCardModel; guide?: RoboGuide; onDone?: () => void }) {
  const { t } = usePdfitI18n();
  const saving = () => card.saving;
  useSyncExternalStore(card.subscribe, saving, saving);
  const [draft, setDraft] = useState<RoboGuideInput>(guide ? { do: guide.do, when: guide.when, scope: guide.scope } : blank);
  const ready = !!draft.do.trim() && !card.saving;
  const select = { size: 'small', select: true, sx: { minWidth: 104, flex: 1 }, SelectProps: { native: true } } as const;
  return <Box component="form" data-testid={guide ? 'robo-card-edit' : 'robo-card-add'} sx={{ display: 'grid', gap: 1 }}
    onSubmit={async event => {
      event.preventDefault();
      if (!ready || !await (guide ? card.edit(guide.id, draft) : card.add(draft))) return;
      if (!guide) setDraft(blank);
      onDone?.();
    }}>
    <TextField size="small" fullWidth multiline maxRows={4} autoFocus={!!guide} label={t(ROBO.instruction)} value={draft.do}
      onChange={event => setDraft({ ...draft, do: event.target.value })}
      onKeyDown={event => {
        // One line: Enter saves. An IME uses Enter to finish a syllable.
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.currentTarget.closest('form')?.requestSubmit();
      }} inputProps={{ maxLength: ROBO_GUIDE_LIMIT }} />
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      <TextField {...select} label={t(ROBO.target)} value={draft.when}
        onChange={event => setDraft({ ...draft, when: event.target.value as RoboGuideInput['when'] })}>
        {ROBO_GUIDE_TARGETS.map(when => <option key={when} value={when}>{t(ROBO_TARGET[when])}</option>)}
      </TextField>
      {!guide && <TextField {...select} label={t(ROBO.scope)} value={draft.scope}
        onChange={event => setDraft({ ...draft, scope: event.target.value as RoboGuideScope })}>
        {SCOPES.map(scope => <option key={scope} value={scope}>{t(scope === 'book' ? ROBO.book : ROBO.reader)}</option>)}
      </TextField>}
      {guide && <Button size="small" onClick={onDone}>{t(ROBO.cancel)}</Button>}
      <Button type="submit" size="small" variant="contained" disabled={!ready}>{t(guide ? ROBO.save : ROBO.add)}</Button>
    </Box>
  </Box>;
});

const GuideList = memo(function GuideList({ card, scope }: { card: RoboCardModel; scope: RoboGuideScope }) {
  const { t } = usePdfitI18n();
  const saving = () => card.saving;
  useSyncExternalStore(card.subscribe, saving, saving);
  const rows = () => card.card?.guides;
  useSyncExternalStore(card.subscribe, rows, rows);
  const titleId = useId();
  // The line being edited; a view choice that ends with this popup.
  const [editing, setEditing] = useState<string>();
  const guides = card.card?.guides.filter(guide => guide.scope === scope) ?? [];
  if (!guides.length) return null;
  return <Box component="section" aria-labelledby={titleId} data-testid={'robo-card-' + scope}>
    <Typography id={titleId} component="h3" variant="subtitle2" fontWeight={700}>{t(scope === 'book' ? ROBO.book : ROBO.reader)}</Typography>
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1, mt: .5 }}>
      {guides.map(guide => <Box component="li" key={guide.id} data-guide={guide.id}
        sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5, p: 1 }}>
        {editing === guide.id ? <GuideForm card={card} guide={guide} onDone={() => setEditing(undefined)} /> : <>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: .5 }}>
            <Typography dir="auto" variant="body2" sx={{ flex: 1, minWidth: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{guide.do}</Typography>
            <IconButton size="small" aria-label={t(ROBO.edit)} title={t(ROBO.edit)} disabled={card.saving} onClick={() => setEditing(guide.id)}>
              <EditOutlined fontSize="small" />
            </IconButton>
            <IconButton size="small" aria-label={t(ROBO.remove)} title={t(ROBO.remove)} disabled={card.saving} onClick={() => void card.remove(guide.id)}>
              <DeleteOutline fontSize="small" />
            </IconButton>
          </Box>
          {guide.why && <Typography dir="auto" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{guide.why}</Typography>}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: .5, mt: .5 }}>
            <Chip size="small" label={t(ROBO_AUTHOR[guide.by])} color={guide.by === 'reader' ? 'primary' : 'default'} variant="outlined" />
            <Chip size="small" label={t(ROBO_TARGET[guide.when])} variant="outlined" />
            <Typography variant="caption" color="text.secondary">{t(ROBO.counts, { used: guide.used, good: guide.good, bad: guide.bad })}</Typography>
          </Box>
        </>}
      </Box>)}
    </Box>
  </Box>;
});

const StudySettings = memo(function StudySettings({ model }: { model: RoboModel }) {
  const { t } = usePdfitI18n();
  const preferences = () => [model.preference('depth'), model.preference('length'),
    ...ROBO_KINDS.map(kind => model.enabled(kind))].join(':');
  useSyncExternalStore(model.subscribe, preferences, preferences);
  return <Box component="section" sx={{ display: 'grid', gap: 1 }}>
    <Typography variant="subtitle2">{t(ROBO.auto)}</Typography>
    <Box sx={{ display: 'flex', gap: .5, flexWrap: 'wrap' }}>
      {ROBO_KINDS.map(kind => <Chip key={kind} size="small" label={t(ROBO_TARGET[kind])}
        aria-pressed={model.enabled(kind)} color={model.enabled(kind) ? 'primary' : 'default'}
        variant={model.enabled(kind) ? 'filled' : 'outlined'} onClick={() => model.toggleKind(kind)} />)}
    </Box>
    <Box sx={{ display: 'flex', gap: 1, mt: .5 }}>
      {(['depth', 'length'] as const).map(key => <TextField key={key} select size="small" fullWidth
        SelectProps={{ native: true }} label={t(ROBO[key])} value={model.preference(key)}
        onChange={e => model.configure(key, Number(e.target.value) as 1 | 2 | 3)}>
        {(key === 'depth' ? ROBO_DEPTH : ROBO_LENGTH).map((label, i) => <option key={label} value={i + 1}>{t(label)}</option>)}
      </TextField>)}
    </Box>
  </Box>;
});

/** The reader card: what the robot has taken from the reader's reactions, and the lines the reader wrote. */
export const RoboCardPopup = memo(function RoboCardPopup({ book, model, openerId }: { book: CommentBook; model: RoboModel; openerId: string }) {
  const { t, language } = usePdfitI18n();
  const card = model.card;
  const visible = () => card.opened ? card.getVersion() : null;
  useSyncExternalStore(card.subscribe, visible, visible);
  if (!card.opened) return null;
  const data = card.card;
  const busy = card.reflecting;
  return <ViewerPopupFrame kind="robo-card" book={book} testId="robo-card" title={t(ROBO.card)} onClose={() => { card.close(); document.getElementById(openerId)?.focus(); }}
    minWidth={280} minHeight={260} actions={<ViewerPopupRefreshButton onRefresh={card.load} busy={card.loading} />}>
    <Box aria-busy={card.loading || undefined} sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 1.5, display: 'grid', gap: 1.5, alignContent: 'start' }}>
      <StudySettings model={model} />
      {card.error && <Alert severity="error" data-testid="robo-card-error">{t(ROBO_FAILURE[card.error])}</Alert>}
      {!data && card.loading && <CircularProgress size={22} aria-hidden="true" sx={{ justifySelf: 'center' }} />}
      {data && <>
        <Box component="section" data-testid="robo-card-status" sx={{ display: 'grid', gap: .25 }}>
          <Typography variant="body2" data-level={data.quiz.level}>{t(ROBO.level, { level: data.quiz.level, detail: t(ROBO_LEVEL[data.quiz.level]) })}</Typography>
          <Typography variant="body2" data-form={data.quiz.form}>{t(ROBO.form, { detail: t(ROBO_FORM[data.quiz.form]) })}</Typography>
          {data.quiz.retry && <Typography variant="body2">{t(ROBO.quizRetry)}</Typography>}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: .5 }}>
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 160 }}>
              <span data-testid="robo-card-pending">{t(ROBO.pending, { count: data.pending })}</span>{' · '}
              {data.reflectedAt ? t(ROBO.reflected, { time: new Date(data.reflectedAt).toLocaleString(language) }) : t(ROBO.neverReflected)}
            </Typography>
            <Button size="small" variant="outlined" data-testid="robo-card-reflect" disabled={!card.canReflect} aria-busy={busy || undefined}
              startIcon={busy ? <CircularProgress size={14} color="inherit" aria-hidden="true" /> : undefined}
              onClick={() => void card.reflect(model.language)}>{t(busy ? ROBO.reflecting : ROBO.reflect)}</Button>
          </Box>
        </Box>
        {!data.guides.length && <Typography variant="body2" color="text.secondary" data-testid="robo-card-empty">{t(ROBO.empty)}</Typography>}
        <GuideList card={card} scope="book" />
        <GuideList card={card} scope="reader" />
        <GuideForm card={card} />
      </>}
    </Box>
  </ViewerPopupFrame>;
});
