import type { ComicPlot } from './plot.js';

export type ComicAssembledPage = {
  page: number;
  layoutId: string;
  width: number;
  height: number;
  displayWidth?: number;
  displayHeight?: number;
  panelNumbers?: number[];
};

export type ComicLayoutPreviewPage = {
  page: number;
  panelNumbers: number[];
  layout: { id: string; label: string };
  panels: { direction: string }[];
};

export function comicPagePlots(
  page: ComicAssembledPage,
  panels: readonly { page: number; plot?: ComicPlot }[],
) {
  const numbers = page.panelNumbers ?? panels.map((_, index) => index + 1);
  return numbers.flatMap(number => {
    const panel = panels[number - 1];
    return panel?.plot ? [{ number, sourcePage: panel.page, plot: panel.plot }] : [];
  });
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseComicAssembledPages(value: unknown, panelCount: number): ComicAssembledPage[] | null {
  const source = record(value)?.pages;
  if (!Array.isArray(source) || !source.length || !panelCount) return null;
  const pages: ComicAssembledPage[] = [];
  let nextPanel = 1;
  for (const value of source) {
    const raw = record(value);
    if (!raw) return null;
    const { page, layoutId, width, height, displayWidth, displayHeight, panelNumbers } = raw;
    if (page !== pages.length + 1 || typeof layoutId !== 'string' || !layoutId.trim() ||
        typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1 ||
        typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1) return null;
    const item: ComicAssembledPage = { page, layoutId, width, height };
    if (displayWidth !== undefined || displayHeight !== undefined) {
      if (typeof displayWidth !== 'number' || !Number.isSafeInteger(displayWidth) || displayWidth < 1 || displayWidth > width ||
          typeof displayHeight !== 'number' || !Number.isSafeInteger(displayHeight) || displayHeight < 1 || displayHeight > height ||
          displayWidth / displayHeight !== width / height) return null;
      item.displayWidth = displayWidth;
      item.displayHeight = displayHeight;
    }
    if (panelNumbers === undefined && source.length === 1) {
      // Older ComicAI versions reported a single page containing every cut.
      nextPanel = panelCount + 1;
    } else {
      if (!Array.isArray(panelNumbers) || !panelNumbers.length) return null;
      const numbers: number[] = [];
      for (const number of panelNumbers) {
        if (number !== nextPanel || nextPanel > panelCount) return null;
        numbers.push(nextPanel++);
      }
      item.panelNumbers = numbers;
    }
    pages.push(item);
  }
  return nextPanel === panelCount + 1 ? pages : null;
}

export function parseComicLayoutPreview(value: unknown): ComicLayoutPreviewPage[] | null {
  const root = record(value);
  if (!root) return null;
  const legacy = root.pages === undefined;
  const source = legacy ? [{ ...root, page: 1 }] : root.pages;
  if (!Array.isArray(source) || !source.length) return null;
  const pages: ComicLayoutPreviewPage[] = [];
  let nextPanel = 1;
  for (const value of source) {
    const raw = record(value);
    const layout = record(raw?.layout);
    if (!raw || raw.page !== pages.length + 1 || !layout || typeof layout.id !== 'string' ||
        typeof layout.label !== 'string' || !Array.isArray(raw.panels) || !raw.panels.length) return null;
    const directions: ComicLayoutPreviewPage['panels'] = [];
    const panelNumbers: number[] = [];
    for (const entry of raw.panels) {
      const direction = record(entry)?.direction;
      if (typeof direction !== 'string') return null;
      directions.push({ direction });
      panelNumbers.push(nextPanel++);
    }
    const assigned = raw.panelNumbers;
    if (!legacy && (!Array.isArray(assigned) || assigned.length !== panelNumbers.length ||
        panelNumbers.some((number, i) => assigned[i] !== number))) return null;
    pages.push({ page: raw.page, layout: { id: layout.id, label: layout.label }, panels: directions, panelNumbers });
  }
  return pages;
}
