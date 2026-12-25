export const ROBO_MESSAGES = '/robo';
export const ROBO_REDRAFT = { redraft: true } as const;
export function isRoboRedraft(data: unknown): data is typeof ROBO_REDRAFT {
  return !!data && typeof data === 'object' && 'redraft' in data && data.redraft === true;
}
export const ROBO_BATCH = 64;
export type RoboInput = { page: number; language: string };
export type RoboQuiz = { choices: string[]; correct: number; explanation: string; feedback?: string[] };
/** `commented` stays true once the message was copied into a comment. `rating` is the reader's latest one. */
export type RoboMessage = { id: string; page: number; text: string; quiz?: RoboQuiz; commented?: boolean; rating?: 1 | -1 };

export function parseRoboQuiz(value: unknown): RoboQuiz | null {
  if (!value || typeof value !== 'object') return null;
  const { choices, correct, explanation, feedback } = value as Record<string, unknown>;
  if (!Array.isArray(choices) || choices.length !== 3 ||
      choices.some(s => typeof s !== 'string' || !s.trim() || s.length > 90) ||
      typeof correct !== 'number' || !Number.isInteger(correct) || correct < 0 || correct >= choices.length ||
      typeof explanation !== 'string' || !explanation.trim() || explanation.length > 200) return null;
  const labels = choices.map(s => s.trim());
  const keys = labels.map(s => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ''));
  if (new Set(keys).size !== 3) return null;
  const quiz: RoboQuiz = { choices: labels, correct, explanation: explanation.trim() };
  if (Array.isArray(feedback) && feedback.length === 3 &&
      feedback.every(s => typeof s === 'string' && s.trim() && s.length <= 200)) {
    quiz.feedback = feedback.map(s => s.trim());
  }
  return quiz;
}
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
  const quiz = 'quiz' in value ? parseRoboQuiz(value.quiz) : null;
  const commented = 'commented' in value && value.commented === true;
  const rating = 'rating' in value && (value.rating === 1 || value.rating === -1) ? value.rating : undefined;
  return { id, page, text, ...(quiz ? { quiz } : {}), ...(commented ? { commented } : {}), ...(rating ? { rating } : {}) };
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
