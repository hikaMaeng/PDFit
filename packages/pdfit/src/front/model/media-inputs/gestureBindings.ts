import { accountScopedName, onPdfitBrowserAccountConfigured } from '../browserAccount.js';
import { Emitter } from '../page-translation/Emitter.js';
import { HAND_GESTURES, type HandGesture } from './handGestures.js';
import { newCondition, parseCondition, type GestureCondition } from './gestureRules.js';

import { gestureRoute, isGestureCommand, parseGestureSettings, type GestureCommand, type GestureRule } from '../../../common/protocol/media-inputs/index.js';
export { VIEWER_GESTURE_COMMANDS, type GestureCommand, type GestureTrigger, type GestureRule } from '../../../common/protocol/media-inputs/index.js';
type Bindings = Record<HandGesture, GestureCommand>;

const DEFAULT_BINDINGS: Readonly<Bindings> = {
  Pointing_Up: 'nextPage', Victory: 'previousPage', Closed_Fist: 'none', Open_Palm: 'none',
  Thumb_Up: 'none', Thumb_Down: 'none', ILoveYou: 'none',
};
const LEGACY_KEY = 'pdfit.media.gestureBindings.v1';
const STORAGE_KEY = 'pdfit.media.gestureRules.v2';
export const DEFAULT_GESTURE_INTERVAL_MS = 500;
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
  private connected = false;
  private writes = Promise.resolve();
  private revision = 0;

  async connectAccount() {
    this.connected = true;
    const revision = this.revision;
    try {
      const response = await fetch(gestureRoute.path, { method: gestureRoute.read, cache: 'no-store', signal: AbortSignal.timeout(5000) });
      const saved = response.ok && parseGestureSettings(await response.json());
      if (revision !== this.revision) return;
      if (!saved) throw new Error('Gesture settings unavailable');
      if (saved.rules) {
        this.rules = saved.rules;
        try { localStorage.setItem(accountScopedName(STORAGE_KEY), JSON.stringify(saved.rules)); } catch { /* Optional cache. */ }
        this.emit();
      } else if (localStorage.getItem(accountScopedName(STORAGE_KEY)) !== null || localStorage.getItem(accountScopedName(LEGACY_KEY)) !== null) {
        this.persist(this.rules, true);
      }
    } catch {
      this.saveFailed = true;
      this.emit();
    }
  }

  private persist(rules: GestureRule[], initial = false) {
    const revision = ++this.revision;
    this.writes = this.writes.then(async () => {
      if (revision !== this.revision) return;
      try {
        const response = await fetch(gestureRoute.path, {
          method: gestureRoute.save, headers: { 'Content-Type': 'application/json', ...(initial && { 'If-None-Match': '*' }) },
          body: JSON.stringify({ rules }), signal: AbortSignal.timeout(10000),
        });
        if (initial && response.status === 412 && revision === this.revision) {
          await this.connectAccount();
          return;
        }
        if (!response.ok) throw new Error('Could not save gestures');
      } catch {
        if (revision !== this.revision) return;
        this.saveFailed = true;
        this.emit();
      }
    });
  }

  constructor() {
    super();
    if (typeof window === 'undefined') return;
    const reload = () => {
      this.revision++;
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
    this.save([...this.rules, {
      id, name: '', conditions: [newCondition('rightFingers')], command: 'none',
      trigger: 'once', intervalMs: DEFAULT_GESTURE_INTERVAL_MS, mix: false,
    }]);
  }

  update(id: string, update: (rule: GestureRule) => GestureRule): void {
    this.save(this.rules.map((rule) => rule.id === id ? update(rule) : rule));
  }

  remove(id: string): void {
    this.save(this.rules.filter((rule) => rule.id !== id));
  }

  reset(): void {
    this.save(migrate(DEFAULT_BINDINGS));
  }

  private save(rules: GestureRule[]): void {
    try {
      window.localStorage.setItem(accountScopedName(STORAGE_KEY), JSON.stringify(rules));
      this.saveFailed = false;
    } catch {
      this.saveFailed = !this.connected;
    }
    this.rules = rules;
    if (this.connected) this.persist(rules);
    this.emit();
  }
}

export const gestureBindings = new GestureBindings();
