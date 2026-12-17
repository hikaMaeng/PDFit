import { useState } from 'react';
import { Alert, Box, IconButton, type AlertProps } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';

type NoticeProps = Omit<AlertProps, 'onClose'> & { compact?: boolean; onDismiss?: () => void };

// Dismiss the notice only. A failed load or a save conflict still guards the form.
export function DismissibleAlert(props: NoticeProps) {
  return <Notice key={typeof props.children === 'string' ? props.children : props.severity} {...props} />;
}

function Notice({ action, compact, onDismiss, sx = [], ...props }: NoticeProps) {
  const { t } = usePdfitI18n();
  const [hidden, setHidden] = useState(false);
  if (hidden) return action ? <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>{action}</Box> : null;
  const close = <IconButton type="button" size="small" color="inherit" aria-label={t('close')} title={t('close')}
    onClick={(event) => {
      event.stopPropagation();
      if (onDismiss) onDismiss();
      else setHidden(true);
    }}>
    <CloseIcon fontSize="small" />
  </IconButton>;
  if (compact) return <Box component="span" id={props.id} role="alert" sx={{
    display: 'flex', gap: .5, alignItems: 'center', justifyContent: 'space-between', overflowWrap: 'anywhere',
  }}>
    {props.children}{close}
  </Box>;
  return <Alert {...props} sx={[{
    flexShrink: 0, overflowWrap: 'anywhere',
    '& .MuiAlert-message': { minWidth: 0 },
    '& .MuiAlert-action': { alignItems: 'flex-start', flexShrink: 0, pl: 0.5 },
  }, ...(Array.isArray(sx) ? sx : [sx])]} action={<>
    {action}
    {close}
  </>} />;
}
