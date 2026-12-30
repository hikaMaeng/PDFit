import { pageSliderScale } from './pageSliderScale.js';

export type NumberDraft = { base: string; text: string };

// A navigation or scale change supersedes an uncommitted edit in this field.
export function currentDraft(value: string, draft: NumberDraft | null) {
  return draft?.base === value ? draft : null;
}

export function submittedPage(text: string, explicit: boolean, startupPage?: number) {
  const page = Number.parseInt(text, 10);
  if (!Number.isFinite(page) || (!explicit && page === startupPage)) return null;
  return page;
}

export function submittedZoom(text: string, displayed: string) {
  const percent = Number.parseFloat(text);
  return Number.isFinite(percent) && text !== displayed ? percent / 100 : null;
}

export function wheelPage(text: string, current: number, count: number, coverAlone: boolean | undefined,
  event: Pick<WheelEvent, 'deltaY' | 'deltaX' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
  if (count < 1 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
      !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return null;
  const { position, page } = pageSliderScale(coverAlone);
  const typed = Number(text);
  const base = Number.isInteger(typed) && typed >= 1 && typed <= count ? typed : current;
  const next = position(base) - Math.sign(event.deltaY);
  return page(Math.max(1, Math.min(position(count), next)));
}
