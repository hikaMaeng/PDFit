import { parseCondition, type GestureCondition } from './gestureRules.js';

export const gestureRoute = { path: '/api/settings/gestures', read: 'GET', save: 'PUT' } as const;
export const VIEWER_GESTURE_COMMANDS = ['none', 'nextPage', 'previousPage', 'firstPage', 'lastPage', 'zoomIn', 'zoomOut', 'fitWidth', 'fitHeight'] as const;
export type GestureCommand = typeof VIEWER_GESTURE_COMMANDS[number];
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

export function isGestureCommand(value: unknown): value is GestureCommand {
  return VIEWER_GESTURE_COMMANDS.some((command) => command === value);
}

export type GestureSettings = { rules: GestureRule[] | null };

export function parseGestureSettings(value: unknown): GestureSettings | undefined {
  if (!value || typeof value !== 'object' || !('rules' in value)) return;
  if (value.rules === null) return { rules: null };
  if (!Array.isArray(value.rules) || value.rules.length > 256) return;
  const rules: GestureRule[] = [];
  const ids = new Set<string>();
  for (const rule of value.rules) {
    if (!rule || typeof rule.id !== 'string' || !rule.id || rule.id.length > 128 || ids.has(rule.id)
      || typeof rule.name !== 'string' || rule.name.length > 512 || !isGestureCommand(rule.command)
      || !['once', 'repeat'].includes(rule.trigger) || typeof rule.mix !== 'boolean'
      || (rule.intervalMs !== undefined && (!Number.isSafeInteger(rule.intervalMs) || rule.intervalMs < 1))
      || !Array.isArray(rule.conditions) || !rule.conditions.length || rule.conditions.length > 128) return;
    ids.add(rule.id);
    const conditions: GestureCondition[] = [];
    for (const raw of rule.conditions) {
      const condition = parseCondition(raw);
      if (!condition) return;
      conditions.push(condition);
    }
    rules.push({ id: rule.id, name: rule.name, command: rule.command, conditions,
      trigger: rule.trigger, mix: rule.mix, intervalMs: rule.intervalMs });
  }
  return { rules };
}
