import { favoriteInk, type FavoritePagesState } from '../../../common/protocol/favoritePages.js';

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
export type FavoriteMark = { value: number; color: string; secondColor?: string };

export function favoriteStops(pages: readonly number[], currentPage: number, count: number, coverAlone?: boolean,
  colors: FavoritePagesState['colors'] = {}) {
  const { position } = pageSliderScale(coverAlone);
  const current = position(currentPage);
  const marks: FavoriteMark[] = [];
  let previous: number | undefined;
  let next: number | undefined;
  for (const page of pages) {
    if (page < 1 || page > count) continue;
    const value = position(page);
    const color = favoriteInk(colors[page]);
    const last = marks.at(-1);
    if (last?.value !== value) marks.push({ value, color });
    else if (last.color !== color) last.secondColor = color;
    if (value < current) previous = page;
    if (value > current) next ??= page;
  }
  return { previous, next, marks };
}

// Boundaries halfway between stops. Split each spread's interval between its actual pages.
export function sliderGeometry(count: number, coverAlone?: boolean) {
  const { position, page } = pageSliderScale(coverAlone);
  const last = position(count);
  const center = (stop: number) => (stop - 1) / Math.max(1, last - 1);
  const edge = (stop: number) => stop <= 1 ? 0 : stop > last ? 1 : center(stop - 0.5);
  return {
    anchor: (number: number) => center(position(number)),
    start: (number: number) => {
      if (number > count) return 1;
      const stop = position(number);
      return page(stop) === number ? edge(stop) : (edge(stop) + edge(stop + 1)) / 2;
    },
  };
}

export type SliderIcon = 'clip' | 'sticker' | 'comment' | 'annotation';

export function sliderIcons(pages: Record<SliderIcon, ReadonlySet<number>>, count: number, coverAlone: boolean | undefined,
  width: number) {
  const { anchor } = sliderGeometry(count, coverAlone);
  const entries: { page: number; kind: SliderIcon }[] = [];
  for (const kind of ['clip', 'sticker', 'comment', 'annotation'] as const) {
    for (const page of pages[kind]) {
      if (page >= 1 && page <= count) entries.push({ page, kind });
    }
  }
  entries.sort((a, b) => a.page - b.page);
  const icons = entries.map(({ page, kind }, index) => {
    const target = anchor(page) * width;
    return { page, kind, target, x: target, above: index % 2 === 0 };
  });
  // Space neighbours on each side independently. Keep leaders short even on a crowded rail.
  const gap = 10;
  for (let i = 2; i < icons.length; i++) {
    const icon = icons[i];
    icon.x = Math.min(icon.target + gap, Math.max(icon.x, icons[i - 2].x + gap));
  }
  for (let i = icons.length - 1; i >= 0; i--) {
    const icon = icons[i];
    const limit = i + 2 < icons.length ? icons[i + 2].x - gap : width;
    icon.x = Math.max(0, icon.target - gap, Math.min(icon.x, limit));
  }
  return icons;
}
