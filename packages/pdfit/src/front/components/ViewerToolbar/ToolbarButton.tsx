import type { ReactNode } from 'react';
import { Box, IconButton, Tooltip, type IconButtonProps } from '@mui/material';

export const buttonStyle = { minWidth: 36, minHeight: 36, px: 0.75, py: 0.25, borderRadius: 1 };

export function ButtonContent({ icon, caption }: { icon: ReactNode; caption: string }) {
  return <Box component="span" sx={{ display: 'flex', minWidth: 0, alignItems: 'center', gap: '3px', fontSize: '0.625rem', '& .MuiSvgIcon-root': { fontSize: '1em' } }}>
    {icon}
    <Box component="span" lang="en" translate="no" aria-hidden="true" sx={{ fontSize: 'inherit', lineHeight: 1, fontWeight: 500, textTransform: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{caption}</Box>
  </Box>;
}

export function ToolbarButton({ icon, caption, label, tooltip = label, ...props }: IconButtonProps & { icon: ReactNode; caption: string; label: string; tooltip?: string; 'data-testid'?: string }) {
  const button = <IconButton size="small" aria-label={label} sx={buttonStyle} {...props}><ButtonContent icon={icon} caption={caption} /></IconButton>;
  return <Tooltip title={tooltip} describeChild arrow>{props.disabled ? <span>{button}</span> : button}</Tooltip>;
}
