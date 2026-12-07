import { Emitter } from '../page-translation/Emitter.js';
import { HAND_GESTURES, type HandGesture } from './handGestures.js';

export const VIEWER_GESTURE_COMMANDS = ['none', 'nextPage', 'previousPage', 'firstPage', 'lastPage', 'zoomIn', 'zoomOut', 'fitWidth', 'fitHeight'] as const;
export type GestureCommand = typeof VIEWER_GESTURE_COMMANDS[number];
type Bindings = Record<HandGesture, GestureCommand>;

const DEFAULT_BINDINGS: Readonly<Bindings> = {
  Pointing_Up: 'nextPage', Victory: 'previousPage', Closed_Fist: 'none', Open_Palm: 'none',
  Thumb_Up: 'none', Thumb_Down: 'none', ILoveYou: 'none',
};
const STORAGE_KEY = 'pdfit.media.gestureBindings.v1';

function isGestureCommand(value: unknown): value is GestureCommand {
  return VIEWER_GESTURE_COMMANDS.some((command) => command === value);
}

export function parseGestureBindings(raw: string | null): Bindings {
  const result = { ...DEFAULT_BINDINGS };
  if (!raw) return result;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return result;
    const fields = parsed as Record<string, unknown>;
    for (const gesture of HAND_GESTURES) {
      const value = fields[gesture];
      if (isGestureCommand(value)) result[gesture] = value;
    }
  } catch {
    // A broken preference should not prevent opening a viewer.
  }
  return result;
}

function readBindings(): Bindings {
  try { return parseGestureBindings(window.localStorage.getItem(STORAGE_KEY)); }
  catch { return { ...DEFAULT_BINDINGS }; }
}

class GestureBindings extends Emitter {
  private bindings = readBindings();
  saveFailed = false;

  constructor() {
    super();
    if (typeof window === 'undefined') return;
    window.addEventListener('storage', (event) => {
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      this.bindings = readBindings();
      this.emit();
    });
  }

  commandFor(gesture: HandGesture): GestureCommand {
    return this.bindings[gesture];
  }

  setCommand(gesture: HandGesture, command: string): void {
    if (!isGestureCommand(command)) return;
    this.save({ ...readBindings(), [gesture]: command });
  }

  reset(): void {
    this.save({ ...DEFAULT_BINDINGS });
  }

  private save(bindings: Bindings): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
      this.bindings = bindings;
      this.saveFailed = false;
    } catch {
      this.saveFailed = true;
    }
    this.emit();
  }
}

export const gestureBindings = new GestureBindings();
