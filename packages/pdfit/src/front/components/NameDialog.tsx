import { PopupDialog } from './viewer-popup/Popup.js';
import { DismissibleAlert } from './DismissibleAlert.js';
import { useId, useRef, useState } from 'react';
import { Button, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';

export default function NameDialog({ title, label, submitLabel, pendingLabel, fallbackError, onSubmit, onClose, initialValue = '',
  normalize = (value) => value.trim(), maxLength, testId, inputTestId, submitTestId }: {
  title: string;
  label: string;
  submitLabel: string;
  pendingLabel: string;
  fallbackError: string;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
  initialValue?: string;
  normalize?: (value: string) => string | null;
  maxLength?: number;
  testId?: string;
  inputTestId?: string;
  submitTestId?: string;
}) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef(false);
  const name = normalize(value);
  const invalid = !name || name === initialValue;
  const submit = async () => {
    if (request.current || !name || invalid) return;
    request.current = true;
    setPending(true);
    setError(null);
    try {
      await onSubmit(name);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : fallbackError);
    } finally {
      request.current = false;
      setPending(false);
    }
  };
  return <PopupDialog open onClose={() => { if (!pending) onClose(); }} maxWidth="xs" fullWidth data-testid={testId} aria-labelledby={titleId}>
    <DialogTitle id={titleId}>{title}</DialogTitle>
    <DialogContent>
      <TextField autoFocus fullWidth data-testid={inputTestId} label={label} value={value} disabled={pending}
        onChange={(event) => { setValue(event.target.value); setError(null); }}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit(); }}
        error={Boolean(error)} helperText={error && <DismissibleAlert compact onDismiss={() => setError(null)}>{error}</DismissibleAlert>} inputProps={{ maxLength, translate: 'no' }} sx={{ mt: 1 }} />
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose} disabled={pending}>{t('cancel')}</Button>
      <Button data-testid={submitTestId} variant="contained" onClick={() => void submit()} disabled={invalid || pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </DialogActions>
  </PopupDialog>;
}
