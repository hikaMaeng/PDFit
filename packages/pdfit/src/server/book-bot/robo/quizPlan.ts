import type { RoboQuizForm } from '../../../common/protocol/book-bot/roboFeedback.js';
import type { RoboQuizTrial, RoboTurn } from '../types.js';

export type QuizPlan = { level: 1 | 2 | 3; form: RoboQuizForm; interval: number; retry: RoboQuizTrial | null };

const forms: RoboQuizForm[] = ['case', 'spot', 'predict'];
/** Bubbles that must follow a missed quiz before it is asked again. */
export const RETRY_GAP = 6;

/**
 * `trials` are the quizzes the reader had on screen, oldest first. `recent` is newest first and includes dismissed bubbles.
 * The replay starts from the oldest trial's own level and form, so a truncated list continues instead of restarting at 1.
 *
 * Level, one step per quiz at most, retries (`retryOf`) excluded:
 * - `hard` lowers and `obvious` raises whatever the answer was. With both, `hard` wins.
 * - Otherwise a wrong first answer lowers, and the second correct answer in a row raises.
 * - An unanswered quiz without a reason neither moves the level nor breaks the run of correct answers.
 * - The run restarts after every step, including one the 1..3 bound absorbed.
 * Form: two unanswered quizzes in a row move to the next form and restart that count. Any answer restarts it.
 * Interval: 8 while the last four quizzes were all left unanswered, else 4.
 * Retry: the oldest quiz missed on its first answer that has a clue, is not `retired`,
 * has RETRY_GAP newer bubbles and was not rated `wrong` or `offtopic`.
 */
export function quizPlan(trials: RoboQuizTrial[], recent: RoboTurn[]): QuizPlan {
  let level = trials.find(trial => !trial.retryOf)?.level ?? 1;
  let form = trials[0]?.form ?? 'case';
  let streak = 0, skips = 0, idle = 0;
  for (const trial of trials) {
    const skipped = trial.first === null;
    idle = skipped ? idle + 1 : 0;
    if (!skipped) skips = 0;
    else if (++skips === 2) {
      form = forms[(forms.indexOf(form) + 1) % forms.length];
      skips = 0;
    }
    if (trial.retryOf) continue;
    const step = trial.reasons.includes('hard') ? -1 : trial.reasons.includes('obvious') ? 1
      : skipped ? 0 : trial.first !== trial.correct ? -1 : ++streak === 2 ? 1 : 0;
    if (!step) continue;
    streak = 0;
    level = Math.min(3, Math.max(1, level + step)) as 1 | 2 | 3;
  }
  const retry = trials.find(trial => !trial.retryOf && trial.clue?.trim() && trial.first !== null && trial.first !== trial.correct &&
    trial.choices[trial.first] && !trial.retired &&
    !trial.reasons.some(reason => reason === 'wrong' || reason === 'offtopic') &&
    recent.filter(turn => BigInt(turn.id) > BigInt(trial.id)).length >= RETRY_GAP) ?? null;
  return { level, form, interval: idle >= 4 ? 8 : 4, retry };
}
