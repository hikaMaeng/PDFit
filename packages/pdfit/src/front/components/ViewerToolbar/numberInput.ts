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
