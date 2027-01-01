import { alpha, type Theme } from '@mui/material/styles';

export const THUMB_WIDTH = 6;
export const SCAN_LANE_WIDTH = 2;

export function viewerScrollbar(theme: Theme) {
  return {
    track: { backgroundColor: alpha(theme.palette.background.paper, 0.94) },
    thumb: {
      border: `1px solid ${alpha(theme.palette.text.primary, 0.82)}`,
      borderRadius: 1,
      backgroundColor: alpha(theme.palette.text.primary, 0.18),
    },
  };
}
