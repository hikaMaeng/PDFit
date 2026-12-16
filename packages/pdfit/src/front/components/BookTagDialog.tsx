import { useState, type ReactNode } from 'react';
import { Box, Button, CircularProgress, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import HashTagIcon from './HashTagIcon.js';
import ManualTagInput from './ManualTagInput.js';
import TagChip from './TagChip.js';
import TagColorPicker, { lastTagInputColor, rememberTagInputColor } from './TagColorPicker.js';
import TagManagementDialog from './TagManagementDialog.js';

type Props = {
  file: string;
  currentTags: string[];
  colors: Record<string, string>;
  tags: string[];
  loading: boolean;
  busy: boolean;
  canUseAi: boolean;
  actions?: ReactNode;
  onAdd: (tag: string, color: string) => Promise<boolean>;
  onRemove: (tag: string) => void;
  onClose: () => void;
};

export default function BookTagDialog({ file, currentTags, tags, colors, loading, busy, canUseAi, actions, onAdd, onRemove, onClose }: Props) {
  const { t, ui } = usePdfitI18n();
  const [draft, setDraft] = useState('');
  const [color, setColor] = useState(lastTagInputColor);

  async function add(tag: string) {
    if (!busy && await onAdd(tag, color)) setDraft('');
  }

  function close() {
    if (busy) return;
    // Closing with a non-empty draft has always submitted that tag.
    if (draft.trim() && !currentTags.includes(draft.trim())) void add(draft);
    onClose();
  }

  return <TagManagementDialog open onClose={close}>
    <DialogTitle sx={{ pb: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <HashTagIcon color="primary" fontSize="small" />
        {t('manageTags')}
      </Box>
    </DialogTitle>
    <DialogContent>
      {loading ? <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
        <CircularProgress size={24} />
      </Box> : <>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          {ui("파일명 :")}{' '}<Box component="span" translate="no">{file}</Box>
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 2, minHeight: 32 }}>
          {currentTags.length === 0 ? <Typography variant="caption" color="text.disabled">{t('noTags')}</Typography>
            : currentTags.map(tag => <TagChip hashLabel key={tag} tag={tag} color={colors[tag]} disabled={busy} onDelete={() => onRemove(tag)} />)}
        </Box>
        <ManualTagInput tags={tags} assignedTags={currentTags} value={draft} disabled={busy}
          onInputChange={setDraft} onAdd={tag => void add(tag)}>
          <TagColorPicker color={color} onChange={next => { setColor(next); rememberTagInputColor(next); }}
            label={ui("새 태그 색상")} variant="swatch" />
          <Button data-testid="add-tag-button" variant="contained" size="small" disabled={busy}
            onClick={event => {
              if (draft.trim()) void add(draft);
              else event.currentTarget.parentElement?.querySelector('input')?.focus();
            }}
            sx={{ flexShrink: 0, bgcolor: '#3b82f6', color: '#ffffff', '&:hover': { bgcolor: '#2563eb' } }}>{ui("추가")}</Button>
        </ManualTagInput>
        {!canUseAi && <Typography data-testid="pdf-auto-classify-access-guide" variant="body2" color="text.secondary"
          sx={{ mt: 2, fontSize: 14, lineHeight: 1.6 }}>{ui('유료 이용권 결제 시 AI 자동태그를 사용할 수 있습니다.')}</Typography>}
      </>}
    </DialogContent>
    <DialogActions sx={{ justifyContent: actions ? 'space-between' : 'flex-end' }}>
      {actions}
      <Button disabled={busy} onClick={close}>{t('close')}</Button>
    </DialogActions>
  </TagManagementDialog>;
}
