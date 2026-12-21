export const ROBO_MESSAGES = '/robo';
export const ROBO_REDRAFT = { redraft: true } as const;
export function isRoboRedraft(data: unknown): data is typeof ROBO_REDRAFT {
  return !!data && typeof data === 'object' && 'redraft' in data && data.redraft === true;
}
export const ROBO_BATCH = 64;
export type RoboInput = { page: number; language: string };
export type RoboMessage = { id: string; page: number; text: string };
export type RoboHistory = { messages: RoboMessage[]; more: boolean };

export function isRoboId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

export function parseRoboInput(value: unknown): RoboInput | null {
  if (!value || typeof value !== 'object') return null;
  const { page, language } = value as Record<string, unknown>;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 ||
      typeof language !== 'string' || !/^[a-z]{2}$/.test(language)) return null;
  return { page, language };
}

export function parseRoboMessage(value: unknown): RoboMessage | null {
  if (!value || typeof value !== 'object') return null;
  const { id, page, text } = value as Record<string, unknown>;
  if (!isRoboId(id) || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 ||
      typeof text !== 'string' || !text.trim()) return null;
  return { id, page, text };
}

export function parseRoboHistory(value: unknown): RoboHistory | null {
  if (!value || typeof value !== 'object') return null;
  const { messages, more } = value as Record<string, unknown>;
  if (!Array.isArray(messages) || typeof more !== 'boolean' || (more && !messages.length)) return null;
  const rows: RoboMessage[] = [];
  for (const item of messages) {
    const row = parseRoboMessage(item);
    if (!row || (rows.length && BigInt(rows[rows.length - 1].id) >= BigInt(row.id))) return null;
    rows.push(row);
  }
  return { messages: rows, more };
}
