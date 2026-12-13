import type { ComicPanel, ComicStoryboard } from './index.js';

export const COMIC_BALLOON_PURPOSES = ['speech', 'thought', 'exclamation', 'narration'] as const;
export type ComicBalloonPurpose = typeof COMIC_BALLOON_PURPOSES[number];
export type ComicBalloonEditLine = { line: number; speaker: string; slot: number; purpose: ComicBalloonPurpose; forceFit: boolean };
export type ComicBalloonEdit = { panel: number; lines: ComicBalloonEditLine[] };

const shapes = { speech: 'oval', thought: 'cloud', exclamation: 'burst', narration: 'caption' } as const;
export const comicBalloonShape = (purpose: ComicBalloonPurpose) => shapes[purpose];

type ComicBalloonSlot = { box: [number, number, number, number]; tail: [number, number] | null };
export type ComicBalloonPanel = { width: number; height: number; slots: ComicBalloonSlot[]; lines: ComicBalloonEditLine[] };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isComicBalloonPurpose(value: unknown): value is ComicBalloonPurpose {
  return COMIC_BALLOON_PURPOSES.some(purpose => purpose === value);
}

export function canUseComicBalloonPurpose(speaker: string, purpose: ComicBalloonPurpose): boolean {
  return speaker !== 'narrator' || purpose === 'narration';
}

function panelLocation(artifact: unknown, panel: number) {
  const root = record(artifact);
  if (!Array.isArray(root?.pages)) return { version: record(root?.layout)?.version };
  for (const raw of root.pages) {
    const page = record(raw);
    if (!Array.isArray(page?.panelNumbers)) continue;
    const index = page.panelNumbers.indexOf(panel);
    if (index < 0) continue;
    const layout = record(page.layout);
    return {
      version: layout?.version,
      frame: Array.isArray(layout?.panels) ? record(layout.panels[index]) : null,
      direction: Array.isArray(page.panels) ? record(page.panels[index]) : null,
    };
  }
  return {};
}

export function isComicInternalBalloonPanel(artifact: unknown, panel: number): boolean {
  return panelLocation(artifact, panel).version === 3;
}

function coordinates(value: unknown, length: 2): [number, number] | null;
function coordinates(value: unknown, length: 4): [number, number, number, number] | null;
function coordinates(value: unknown, length: number): number[] | null {
  return Array.isArray(value) && value.length === length && value.every(point =>
    typeof point === 'number' && Number.isSafeInteger(point) && point >= 0 && point <= 1000) ? value : null;
}

export function readComicBalloonPanel(artifact: unknown, panel: number, dialogue: ComicPanel['dialogue'],
  balloonDraft?: unknown): ComicBalloonPanel | null {
  const saved = panelLocation(artifact, panel);
  if (saved.version !== 3) return null;
  const draft = panelLocation(balloonDraft, panel);
  const fromDraft = draft.version === 3;
  const { frame, direction } = fromDraft ? draft : saved;
  if (!positiveInteger(frame?.width) || !positiveInteger(frame?.height) ||
      !Array.isArray(frame.balloonSlots) || !dialogue.length) return null;
  const slots: ComicBalloonSlot[] = [];
  for (const entry of frame.balloonSlots) {
    const raw = record(entry);
    const box = coordinates(raw?.box, 4);
    const tail = coordinates(raw?.tail, 2);
    if (!box || box[2] === 0 || box[3] === 0 || box[0] + box[2] > 1000 || box[1] + box[3] > 1000 ||
        (raw?.tail != null && !tail)) return null;
    slots.push({ box, tail });
  }
  const active = record(direction?.balloons)?.slots;
  if (!Array.isArray(active) || active.length !== dialogue.length) return null;
  const lines: ComicBalloonEditLine[] = [];
  for (const [index, { speaker, purpose }] of dialogue.entries()) {
    const selected = record(active[index]);
    if (!selected) return null;
    const box = coordinates(selected.box, 4);
    if (!box) return null;
    const matches = slots.flatMap((slot, i) => slot.box.every((point, j) => point === box[j]) ? [i + 1] : []);
    const slot = selected.slotId ?? (matches.length === 1 ? matches[0] : undefined);
    if (!positiveInteger(slot) || !matches.includes(slot) || slot <= (lines.at(-1)?.slot ?? 0) ||
        (selected.forceFit !== undefined && typeof selected.forceFit !== 'boolean')) return null;
    const inferred = COMIC_BALLOON_PURPOSES.find(purpose => comicBalloonShape(purpose) === selected.shape);
    const savedPurpose = fromDraft && inferred ? inferred : purpose;
    lines.push({ line: index + 1, speaker, slot, purpose: isComicBalloonPurpose(savedPurpose) ? savedPurpose :
      speaker === 'narrator' ? 'narration' : inferred ?? 'speech', forceFit: selected.forceFit === true });
  }
  return { width: frame.width, height: frame.height, slots, lines };
}

export function parseComicBalloonEdit(value: unknown, story: ComicStoryboard, artifact: unknown, balloonDraft?: unknown): ComicBalloonEdit | null {
  const raw = record(value);
  if (!raw || Object.keys(raw).some(key => key !== 'panel' && key !== 'lines') || !positiveInteger(raw.panel) ||
      !Array.isArray(raw.lines) || !raw.lines.length) return null;
  const dialogue = story.panels[raw.panel - 1]?.dialogue;
  const original = dialogue && readComicBalloonPanel(artifact, raw.panel, dialogue, balloonDraft);
  if (!original || raw.lines.length > original.lines.length) return null;
  const edits = new Map<number, ComicBalloonEditLine>();
  for (const entry of raw.lines) {
    const item = record(entry);
    if (!item || Object.keys(item).some(key => !['line', 'speaker', 'slot', 'purpose', 'forceFit'].includes(key)) ||
        !positiveInteger(item.line) || edits.has(item.line) || !positiveInteger(item.slot) || !original.slots[item.slot - 1] ||
        typeof item.speaker !== 'string' || original.lines[item.line - 1]?.speaker !== item.speaker ||
        !isComicBalloonPurpose(item.purpose) || !canUseComicBalloonPurpose(item.speaker, item.purpose) ||
        typeof item.forceFit !== 'boolean') return null;
    edits.set(item.line, { line: item.line, speaker: item.speaker, slot: item.slot, purpose: item.purpose, forceFit: item.forceFit });
  }
  let previousSlot = 0;
  for (const line of original.lines) {
    const next = edits.get(line.line) ?? line;
    if (next.slot <= previousSlot) return null;
    previousSlot = next.slot;
  }
  return { panel: raw.panel, lines: [...edits.values()].sort((a, b) => a.line - b.line) };
}
