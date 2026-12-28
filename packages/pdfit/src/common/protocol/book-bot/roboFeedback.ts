import { isRoboId, ROBO_LESSONS } from './robo.js';

/** Mounted next to ROBO_MESSAGES. Every route takes the book as `?folder=&filename=`. */
export const ROBO_EVENTS = '/robo/events';
export const ROBO_CARD = '/robo/card';
export const ROBO_REFLECT = '/robo/reflect';

export const ROBO_EVENT_BATCH = 50;
export const ROBO_NOTE_LIMIT = 300;
export const ROBO_GUIDE_LIMIT = 200;

/** What a rating says. Each reason has a fixed meaning in the reflection prompt. */
export const ROBO_REASONS = {
  good: ['fresh', 'useful', 'fun'],
  bad: ['obvious', 'hard', 'wrong', 'tone', 'offtopic'],
} as const;
export type RoboReason = (typeof ROBO_REASONS)['good' | 'bad'][number];
export type RoboRating = 1 | -1;

/**
 * Reader reactions. The table stores `type` as text and `detail` as JSON, so a new robot feature
 * adds a member here and a sentence in `describeEvent`; no migration is needed.
 */
export type RoboEventInput = { key: string; messageId: string } & (
  /** The bubble left the screen. `ms` is time it was visible, not reading time. */
  | { type: 'seen'; detail: { ms: number } }
  /** The reader went back to a bubble they had already passed. */
  | { type: 'revisited'; detail: Record<string, never> }
  | { type: 'rated'; detail: { value: RoboRating | 0; reasons: RoboReason[]; note?: string } }
  | { type: 'dismissed'; detail: Record<string, never> }
  | { type: 'restored'; detail: Record<string, never> }
  /** `attempt` starts at 1. Only the first attempt counts toward the quiz level. */
  | { type: 'answered'; detail: { choice: number; attempt: number } }
);
export type RoboEventType = RoboEventInput['type'];
export type RoboEventsRequest = { language: string; events: RoboEventInput[] };

export const ROBO_GUIDE_TARGETS = ['line', ...ROBO_LESSONS, 'quiz', 'all'] as const;
export type RoboGuideTarget = (typeof ROBO_GUIDE_TARGETS)[number];
export type RoboGuideScope = 'book' | 'reader';
/** One line of the reader card: an instruction the writer prompts follow. */
export type RoboGuide = {
  id: string; scope: RoboGuideScope; when: RoboGuideTarget; do: string; why: string; by: 'robo' | 'reader';
  /** Reactions to the bubbles that reported following this line. */
  used: number; good: number; bad: number;
};
export type RoboQuizForm = 'case' | 'spot' | 'predict';
export type RoboCard = {
  guides: RoboGuide[];
  quiz: { level: 1 | 2 | 3; form: RoboQuizForm; retry: boolean };
  /** Reactions waiting for the next reflection. */
  pending: number;
  reflecting: boolean;
  reflectedAt: string | null;
};
export type RoboGuideInput = { when: RoboGuideTarget; do: string; scope: RoboGuideScope };

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const language = (value: unknown): value is string => typeof value === 'string' && /^[a-z]{2}$/.test(value);
const key = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function parseEvent(value: unknown): RoboEventInput | null {
  const row = record(value);
  if (!row || !key(row.key) || !isRoboId(row.messageId)) return null;
  const base = { key: row.key.toLowerCase(), messageId: row.messageId };
  const detail = record(row.detail) ?? {};
  switch (row.type) {
    case 'seen': return integer(detail.ms, 0, 86_400_000) ? { ...base, type: 'seen', detail: { ms: detail.ms } } : null;
    case 'revisited': case 'dismissed': case 'restored': return { ...base, type: row.type, detail: {} };
    case 'answered': return integer(detail.choice, 0, 5) && integer(detail.attempt, 1, 1000)
      ? { ...base, type: 'answered', detail: { choice: detail.choice, attempt: detail.attempt } } : null;
    case 'rated': {
      const { value: rating, reasons, note } = detail;
      if (rating !== 1 && rating !== -1 && rating !== 0) return null;
      const allowed: readonly string[] = rating === 1 ? ROBO_REASONS.good : rating === -1 ? ROBO_REASONS.bad : [];
      if (!Array.isArray(reasons) || reasons.some(reason => !allowed.includes(reason))) return null;
      if (note !== undefined && (typeof note !== 'string' || note.length > ROBO_NOTE_LIMIT || note.includes('\0'))) return null;
      return { ...base, type: 'rated', detail: { value: rating, reasons: [...new Set(reasons)] as RoboReason[],
        ...(note?.trim() ? { note: note.trim() } : {}) } };
    }
    default: return null;
  }
}

export function parseRoboEvents(value: unknown): RoboEventsRequest | null {
  const body = record(value);
  if (!body || !language(body.language) || !Array.isArray(body.events) ||
      !body.events.length || body.events.length > ROBO_EVENT_BATCH) return null;
  const events = body.events.map(parseEvent);
  return events.every(event => event !== null) ? { language: body.language, events: events as RoboEventInput[] } : null;
}

export function parseRoboGuideInput(value: unknown): RoboGuideInput | null {
  const row = record(value);
  if (!row || typeof row.do !== 'string' || !row.do.trim() || row.do.length > ROBO_GUIDE_LIMIT || row.do.includes('\0') ||
      !ROBO_GUIDE_TARGETS.includes(row.when as RoboGuideTarget) || (row.scope !== 'book' && row.scope !== 'reader')) return null;
  return { do: row.do.trim().replace(/\s+/g, ' '), when: row.when as RoboGuideTarget, scope: row.scope };
}

export function parseRoboReflectRequest(value: unknown): { language: string } | null {
  const row = record(value);
  return row && language(row.language) ? { language: row.language } : null;
}

export function parseRoboCard(value: unknown): RoboCard | null {
  const row = record(value);
  const quiz = record(row?.quiz);
  if (!row || !quiz || !Array.isArray(row.guides) || !integer(quiz.level, 1, 3) || typeof quiz.retry !== 'boolean' ||
      !['case', 'spot', 'predict'].includes(quiz.form as string) || !integer(row.pending, 0, Number.MAX_SAFE_INTEGER) ||
      typeof row.reflecting !== 'boolean' || (row.reflectedAt !== null && typeof row.reflectedAt !== 'string')) return null;
  for (const item of row.guides) {
    const guide = record(item);
    if (!guide || !isRoboId(guide.id) || typeof guide.do !== 'string' || typeof guide.why !== 'string' ||
        (guide.scope !== 'book' && guide.scope !== 'reader') || (guide.by !== 'robo' && guide.by !== 'reader') ||
        !ROBO_GUIDE_TARGETS.includes(guide.when as RoboGuideTarget) ||
        [guide.used, guide.good, guide.bad].some(n => !integer(n, 0, Number.MAX_SAFE_INTEGER))) return null;
  }
  return value as RoboCard;
}
