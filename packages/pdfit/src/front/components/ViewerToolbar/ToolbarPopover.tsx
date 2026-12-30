import { useId, type ReactNode } from 'react';
import { Box, Popover, Stack, Typography } from '@mui/material';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';

type Props = {
  anchor: HTMLElement | null;
  onClose: () => void;
  title: string;
  action: ReactNode;
  children: ReactNode;
};

export function ToolbarPopover({ anchor, onClose, title, action, children }: Props) {
  const titleId = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(anchor !== null);
  return <Popover
    open={anchor !== null}
    anchorEl={anchor}
    onClose={onClose}
    marginThreshold={12}
    anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
    slotProps={{ paper: { ref: paperRef, role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId,
      sx: { width: 'min(320px, calc(100vw - 24px))', mt: 0.5, p: 2 } } }}
  >
    <Stack spacing={1.25} useFlexGap>
      <Box component="header" {...titleBarProps} sx={{ ...viewerPopupTitleBarSx,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, mx: -2, mt: -2, px: 2, pt: 2 }}>
        <Typography id={titleId} component="h2" variant="subtitle2">{title}</Typography>
        {action}
      </Box>
      {children}
    </Stack>
  </Popover>;
}
