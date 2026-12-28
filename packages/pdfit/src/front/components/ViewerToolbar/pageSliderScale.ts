// One slider step per visible row. A separate cover occupies the first row by itself.
export function pageSliderScale(coverAlone: boolean | undefined) {
  const step = coverAlone === undefined ? 1 : 2;
  const offset = coverAlone ? 1 : 0;
  return {
    position: (page: number) => Math.ceil((page + offset) / step),
    page: (position: number) => Math.max(1, (position - 1) * step + 1 - offset),
  };
}
