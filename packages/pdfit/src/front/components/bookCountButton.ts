export const bookCountButtonSx = {
  flexShrink: 0,
  p: .25,
  pointerEvents: 'auto',
  // Scale the artwork and its badge together without shrinking the hit target.
  '& > img, & > svg': { transform: 'scale(.7)' },
  '&:hover, &.Mui-focusVisible': { bgcolor: 'rgba(255,255,255,.18)' },
} as const;
