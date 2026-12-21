import { accountScopedName, onPdfitBrowserAccountConfigured } from '../browserAccount.js';
import { Emitter } from '../page-translation/Emitter.js';
import { HAND_GESTURES, type HandGesture } from './handGestures.js';
import { newCondition, parseCondition, type GestureCondition } from './gestureRules.js';

export const VIEWER_GESTURE_COMMANDS = ['none', 'nextPage', 'previousPage', 'firstPage', 'lastPage', 'zoomIn', 'zoomOut', 'fitWidth', 'fitHeight'] as const;
export type GestureCommand = typeof VIEWER_GESTURE_COMMANDS[number];
type Bindings = Record<HandGesture, GestureCommand>;

const DEFAULT_BINDINGS: Readonly<Bindings> = {
  Pointing_Up: 'nextPage', Victory: 'previousPage', Closed_Fist: 'none', Open_Palm: 'none',
  Thumb_Up: 'none', Thumb_Down: 'none', ILoveYou: 'none',
};
const LEGACY_KEY = 'pdfit.media.gestureBindings.v1';
const STORAGE_KEY = 'pdfit.media.gestureRules.v2';
export const DEFAULT_GESTURE_INTERVAL_MS = 500;
export type GestureTrigger = 'once' | 'repeat';
export type GestureRule = {
  id: string;
  name: string;
  conditions: GestureCondition[];
  command: GestureCommand;
  trigger: GestureTrigger;
  intervalMs?: number;
  mix: boolean;
};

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

function migrate(bindings: Bindings): GestureRule[] {
  return HAND_GESTURES.flatMap((action) => bindings[action] === 'none' ? [] : [{
    id: action, name: '', conditions: [{ target: 'handPose', action }], command: bindings[action],
    trigger: 'once', intervalMs: DEFAULT_GESTURE_INTERVAL_MS, mix: false,
  }]);
}

export function parseGestureRules(raw: string | null, legacy: string | null): GestureRule[] {
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const ids = new Set<string>();
        return parsed.flatMap((rule: Partial<GestureRule> | null) => {
          if (!rule || typeof rule.id !== 'string' || !rule.id || ids.has(rule.id) ||
              !isGestureCommand(rule.command) || !Array.isArray(rule.conditions) || !rule.conditions.length) return [];
          const conditions = rule.conditions.map(parseCondition);
          if (conditions.some((condition) => condition === undefined)) return [];
          ids.add(rule.id);
          return [{ id: rule.id, name: typeof rule.name === 'string' ? rule.name : '',
            conditions: conditions as GestureCondition[], command: rule.command,
            trigger: rule.trigger === 'repeat' ? 'repeat' : 'once',
            intervalMs: positiveInterval(rule.intervalMs), mix: rule.mix === true }];
        });
      }
    } catch {
      // Fall back to preferences from the previous format.
    }
  }
  return migrate(parseGestureBindings(legacy));
}

export function positiveInterval(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function readRules(): GestureRule[] {
  try { return parseGestureRules(window.localStorage.getItem(accountScopedName(STORAGE_KEY)), window.localStorage.getItem(accountScopedName(LEGACY_KEY))); }
  catch { return migrate(DEFAULT_BINDINGS); }
}

class GestureBindings extends Emitter {
  rules = readRules();
  saveFailed = false;

  constructor() {
    super();
    if (typeof window === 'undefined') return;
    const reload = () => {
      this.rules = readRules();
      this.saveFailed = false;
      this.emit();
    };
    onPdfitBrowserAccountConfigured(reload);
    window.addEventListener('storage', (event) => {
      if (event.key === null || event.key === accountScopedName(STORAGE_KEY) || event.key === accountScopedName(LEGACY_KEY)) reload();
    });
  }

  add(): void {
    const id = Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('');
    this.save([...readRules(), {
      id, name: '', conditions: [newCondition('rightFingers')], command: 'none',
      trigger: 'once', intervalMs: DEFAULT_GESTURE_INTERVAL_MS, mix: false,
    }]);
  }

  update(id: string, update: (rule: GestureRule) => GestureRule): void {
    this.save(readRules().map((rule) => rule.id === id ? update(rule) : rule));
  }

  remove(id: string): void {
    this.save(readRules().filter((rule) => rule.id !== id));
  }

  reset(): void {
    this.save(migrate(DEFAULT_BINDINGS));
  }

  private save(rules: GestureRule[]): void {
    try {
      window.localStorage.setItem(accountScopedName(STORAGE_KEY), JSON.stringify(rules));
      this.rules = rules;
      this.saveFailed = false;
    } catch {
      this.saveFailed = true;
    }
    this.emit();
  }
}

export const gestureBindings = new GestureBindings();
