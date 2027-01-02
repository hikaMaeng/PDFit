import { parseRoboQuiz } from '../../../common/protocol/book-bot/robo.js';
import type { RoboQuizForm } from '../../../common/protocol/book-bot/roboFeedback.js';
import { assertBookBotAnswerText } from '../answerText.js';
import type { RoboMeta } from '../types.js';
import { compact, keptGuides, rankIdeas, readable, type Evidence } from './voice.js';

export function quizPrompt({ level, form, retry }: QuizSpec) {
  const style = {
    case: 'ask which choice fits a small situation',
    predict: 'change a condition and ask what follows',
    spot: 'ask which statement misreads the text. Only answer is false, both traps are true',
  };
  return [
    'Quiz: ' + style[form] + '. Level: ' + ['recognise one condition', 'apply one condition', 'combine two conditions'][level - 1] + '.',
    retry ? 'For a quiz use ONLY retry.passage. Revisit the same rule in a new situation. Never copy retry.question or retry.choice.'
      : 'Use current. Avoid earlier questions.',
    'Use a short exact phrase for clue. Test one distinction. Keep choices parallel in wording, comparable in length and mutually exclusive. Avoid invented technical terms and unsupported distractors.',
    'For each wrong choice, identify the particular condition or relationship the reader missed. Keep each feedback line independent of choice order. Never refer to option numbers.',
    'Check that only answer solves the question. Copy clue verbatim. Explain answer and explain each trap briefly in missed, in order. Each explanation must fit a single short sentence.',
    '{"kind":"quiz","clue":"...","question":"...?","answer":"...","traps":["...","..."],"missed":["...","..."],"explanation":"..."}',
  ].join('\n');
}

export type QuizSpec = {
  level: 1 | 2 | 3; form: RoboQuizForm;
  /** Guide ids sent to the writer. */
  guides?: string[];
  /** The missed quiz asked again and the wrong choice the reader made. */
  retry?: { id: string; question: string; choice: string };
};

export function quizDraft(value: Record<string, unknown>, language: string, evidence: Evidence, seed: number, spec: QuizSpec) {
  const { clue, question, answer, traps, explanation, missed, used } = value;
  if (!Array.isArray(traps) || traps.length !== 2 || typeof question !== 'string' || question.length > 145) return null;
  const { retry } = spec;
  // A retry may return to its original, so only that question is compared, and only a near copy is refused.
  const [idea] = rankIdeas(JSON.stringify({ notice: { clue, line: question } }), language,
    retry ? { ...evidence, previous: [retry.question] } : evidence, seed, 'question', [], retry ? .8 : .48);
  const choices = [...traps];
  const correct = seed % 3;
  choices.splice(correct, 0, answer);
  const quiz = parseRoboQuiz({ choices, correct, explanation });
  if (!quiz || !/[?？؟]$/u.test(idea.line)) return null;
  for (const value of [...quiz.choices, quiz.explanation]) {
    assertBookBotAnswerText(value);
    if (!readable(value, language, evidence) || /^(?:[1-3A-C][.)、:]|[①②③]|정답\s*[:：])/iu.test(value)) return null;
  }
  if (retry && quiz.choices.some(choice => compact(choice) === compact(retry.choice))) return null;
  const meta: RoboMeta = { level: spec.level, form: spec.form, clue: idea.clue };
  const kept = keptGuides(used, spec.guides);
  if (kept.length) meta.used = kept.map(id => id.slice(1));
  if (retry) meta.retryOf = retry.id;
  if (!Array.isArray(missed) || missed.length !== 2 ||
      !missed.every(note => typeof note === 'string' && note.trim() && note.length <= 120)) return null;
  const notes: (string | null)[] = missed.map(note => note.trim());
  notes.splice(correct, 0, null);
  const feedback = notes.map(note => note ?? quiz.explanation);
  if (new Set(feedback).size !== 3) return null;
  for (const line of feedback) {
    assertBookBotAnswerText(line);
    if (!readable(line, language, evidence) ||
        (language === 'ko' && (!/[가-힣]/.test(line) || line.length > 78 || /\d+\s*(?:쪽|페이지)/u.test(line)))) return null;
  }
  meta.missed = notes;
  quiz.feedback = feedback;
  return { text: idea.line, quiz, meta };
}
