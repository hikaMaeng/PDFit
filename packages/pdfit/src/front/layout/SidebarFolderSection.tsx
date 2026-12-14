import { useId, type ReactNode } from 'react';
import { Box, ButtonBase, Collapse, Typography, useTheme } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

export default function SidebarFolderSection({ label, ariaLabel = label, icon, actions, open = false, onToggle, children, onEntered, testId, unmountOnExit }: {
  label: string;
  ariaLabel?: string;
  icon: ReactNode;
  actions?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
  onEntered?: () => void;
  testId?: string;
  unmountOnExit?: boolean;
}) {
  const contentId = useId();
  const { palette, direction } = useTheme();
  const color = palette.mode === 'light' ? '#626975' : palette.text.secondary;
  return <Box component="section" aria-label={ariaLabel}>
    <Box sx={{ display: 'flex', alignItems: 'center', px: 1.5, color,
      '&:hover': { bgcolor: palette.mode === 'light' ? '#f7faff' : 'action.hover' } }}>
      <ButtonBase component={onToggle ? 'button' : 'div'} data-testid={testId} onClick={onToggle}
        aria-label={onToggle ? ariaLabel : undefined} aria-expanded={onToggle ? open : undefined}
        aria-controls={onToggle ? contentId : undefined} title={label}
        sx={{ display: 'flex', justifyContent: 'flex-start', gap: 0.5, flex: 1, minWidth: 0, py: 0.75,
          '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 } }}>
        {onToggle && (open ? <ExpandMoreIcon sx={{ fontSize: 16, flexShrink: 0 }} />
          : <ChevronRightIcon sx={{ fontSize: 16, flexShrink: 0, transform: direction === 'rtl' ? 'scaleX(-1)' : undefined }} />)}
        <Box sx={{ display: 'flex', flexShrink: 0 }}>{icon}</Box>
        <Typography noWrap variant="caption" sx={{ marginInlineStart: 0.75, fontWeight: 700 }}>{label}</Typography>
      </ButtonBase>
      {actions && <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>{actions}</Box>}
    </Box>
    {children && <Collapse id={contentId} in={open} timeout="auto" unmountOnExit={unmountOnExit} onEntered={onEntered}>
      {children}
    </Collapse>}
  </Box>;
}
