// One slider step per visible row. A separate cover occupies the first row by itself.
export function pageSliderScale(coverAlone: boolean | undefined) {
  const step = coverAlone === undefined ? 1 : 2;
  const offset = coverAlone ? 1 : 0;
  return {
    position: (page: number) => Math.ceil((page + offset) / step),
    page: (position: number) => Math.max(1, (position - 1) * step + 1 - offset),
  };
}

// Page numbers are sorted. Both halves of a spread share a slider stop.
export function favoriteStops(pages: readonly number[], currentPage: number, count: number, coverAlone?: boolean) {
  const { position } = pageSliderScale(coverAlone);
  const current = position(currentPage);
  const marks: { value: number }[] = [];
  let previous: number | undefined;
  let next: number | undefined;
  for (const page of pages) {
    if (page < 1 || page > count) continue;
    const value = position(page);
    if (marks.at(-1)?.value !== value) marks.push({ value });
    if (value < current) previous = page;
    if (value > current) next ??= page;
  }
  return { previous, next, marks };
}
