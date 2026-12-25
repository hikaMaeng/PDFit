import { Box, Button, Chip, InputBase } from '@mui/material';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ROBO_NOTE_LIMIT, ROBO_REASONS } from '../../../../common/protocol/book-bot/roboFeedback.js';
import { usePdfitI18n } from '../../../i18n/usePdfitI18n.js';
import type { RoboModel } from './model.js';
import { ROBO, ROBO_REASON } from './resource.js';

/** Optional reasons and a note for the rating just given. Nothing here has to be answered. */
export function RoboFeedbackPanel({ model }: { model: RoboModel }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const [note, setNote] = useState('');
  const [focused, setFocused] = useState(false);
  const held = focused || !!note.trim();
  useEffect(() => {
    model.holdNote(held);
    return () => model.holdNote(false);
  }, [model, held]);
  const panel = model.feedback;
  if (!panel) return null;
  const send = () => { if (model.sendNote(note)) setNote(''); };
  return <Box role="group" aria-label={t(ROBO.feedback)} data-testid="robo-feedback" onKeyDown={e => e.stopPropagation()}
    sx={{ mt: .75, pt: .75, borderTop: '1px solid', borderColor: 'divider' }}>
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: .5 }}>
      {ROBO_REASONS[panel.value === 1 ? 'good' : 'bad'].map(reason => {
        const on = panel.reasons.includes(reason);
        return <Chip key={reason} size="small" clickable label={t(ROBO_REASON[reason])} aria-pressed={on} data-reason={reason}
          color={on ? 'primary' : 'default'} variant={on ? 'filled' : 'outlined'} onClick={() => model.toggleReason(reason)}
          sx={{ fontSize: 12, height: 22 }} />;
      })}
    </Box>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: .5, mt: .5 }}>
      <InputBase value={note} placeholder={t(ROBO.note)} onChange={e => setNote(e.target.value)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          send();
        }}
        inputProps={{ 'aria-label': t(ROBO.note), maxLength: ROBO_NOTE_LIMIT, enterKeyHint: 'send' }}
        sx={{ flex: 1, minWidth: 0, fontSize: 13, px: 1, height: 28, borderRadius: '8px', border: '1px solid', borderColor: 'divider',
          '&.Mui-focused': { borderColor: 'primary.main' } }} />
      <Button size="small" disabled={!note.trim()} onClick={send}
        sx={{ fontSize: 12, minWidth: 0, px: 1, textTransform: 'none', flexShrink: 0 }}>{t(ROBO.noteSend)}</Button>
    </Box>
    {panel.thanked && <Box role="status" sx={{ fontSize: 12, color: 'text.secondary', mt: .5 }}>{t(ROBO.thanks)}</Box>}
  </Box>;
}
