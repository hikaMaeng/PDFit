import { ROBO_LESSONS, type RoboInput, type RoboLesson } from '../../../common/protocol/book-bot/robo.js';
import type { RoboGuide } from '../../../common/protocol/book-bot/roboFeedback.js';
import { assertBookBotAnswerText } from '../answerText.js';
import type { RoboDraft } from '../types.js';
import { compact, keptGuides, readable } from './voice.js';

const rules: Record<RoboLesson, [string, string]> = {
  core: ['이 쪽을 배운 뒤 직접 판단할 수 있어야 할 원리 하나와 그 판단이 달라지는 이유나 결과를 써. 주제 소개와 요약은 빼.',
    'Teach the one rule the reader needs to make a decision on this page, then explain why or what follows. No overview.'],
  concept: ['근거 문단에서 용어를 그대로 복사해 term에 넣어. 첫 문장은 term으로 시작해서 뜻을 풀고, 둘째 문장은 그 쓰임을 설명해. 원문과 용어가 다르면 core로 써.',
    'Copy one difficult term from the selected passage into term. Name and define it, then explain its use here.'],
  compare: ['원문에 있는 두 대상을 같은 기준으로 비교하고 구별하는 방법을 밝혀. 비교 기준, 두 대상의 차이 순서로 써.',
    'Contrast two things on one shared criterion and explain how to distinguish them. Include both in the evidence.'],
  condition: ['놓치기 쉬운 조건이나 예외 하나를 밝히고 그 조건이 결과를 어떻게 바꾸는지 설명해.',
    'Identify an easily missed condition or exception and explain how it changes the result.'],
  example: ['본문 규칙을 작은 예에 적용해. 가정임을 첫 문장에 밝히고 입력, 적용 과정, 결과를 순서대로 써. 수치를 검산해.',
    'Apply a rule to a tiny explicitly hypothetical example. Give input, operation and result in order. Check the arithmetic.'],
  steps: ['순서에 의미가 있을 때만, 동작과 그 결과를 한 단계씩 3~5개로 나눠. 번호는 화면에서 붙여.',
    'Only for an ordered process, give 3 to 5 steps showing the change at each step. The viewer adds numbers.'],
};

export function orderedGuides(guides: RoboGuide[]) {
  const rank = (guide: RoboGuide) => (guide.scope === 'book' ? 0 : 2) + (guide.by === 'reader' ? 0 : 1);
  return [...guides].sort((a, b) => rank(a) - rank(b))
    .map(g => ({ id: 'c' + g.id, when: g.when, do: g.do, ...(g.by === 'reader' && { must: true }) }));
}

export function lessonPrompt(input: RoboInput, opening: boolean) {
  const ko = input.language === 'ko';
  return [
    opening ? (ko
      ? '본문에서 중요한 원리 하나와 그 이유를 해요체 두 문장으로 가르쳐요. 문장마다 한 칸씩 써요. source는 근거 문단 번호예요. {"kind":"core","source":1,"parts":["원리…요.","이유…요."]}'
      : 'Teach one rule from the page and why it matters. Use its passage number and two short sentences. {"kind":"core","source":1,"parts":["Rule.","Reason."]}')
    : ko ? '설명은 {"kind":"core","source":1,"parts":["…요.","…요."]}처럼 써. source는 근거 문단 번호, parts는 보통 두 문장이야. 각 문장을 자연스러운 한국어 해요체로 쓰고 “요.”로 끝내. 말투 예시 “기준이 달라져요. 결과를 비교할 수 없어요.” 예시 내용은 쓰지 마. concept만 term도 넣어. example만 가상의 예를 허용해.'
      : 'Lesson JSON: {"kind":"core","source":1,"parts":["...","..."]}. Use a passage number for source. Write the parts in order. Only concept adds term. Only example permits a hypothetical.',
    'Depth: ' + ['beginner', 'general', 'advanced'][(input.depth ?? 2) - 1] +
      '. Per part: ' + ['about 6 words', 'about 10 words', 'one or two detailed sentences'][(input.length ?? 2) - 1] + '.',
    ...(opening ? [] : ROBO_LESSONS.map(kind => kind + ': ' + rules[kind][ko ? 0 : 1])),
  ].join('\n');
}

// Keep OCR punctuation and spacing as stored. The writer selects a passage, never retypes it.
export function passages(current: string, language: string) {
  const rows: { source: number; text: string }[] = [];
  for (const { segment } of new Intl.Segmenter(language, { granularity: 'sentence' }).segment(current)) {
    const last = rows.at(-1);
    if (last && last.text.length + segment.length < 220) last.text += segment;
    else rows.push({ source: rows.length + 1, text: segment });
  }
  return rows;
}

export function draftLesson(value: Record<string, unknown>, lesson: RoboLesson, current: string,
  sources: ReturnType<typeof passages>, previous: string[], input: RoboInput, ids: string[]): RoboDraft | null {
  const selected = typeof value.source === 'number' && Number.isInteger(value.source) ? sources[value.source - 1] : undefined;
  if (!selected) return null;
  let clue = selected.text.trim();
  if (compact(clue).length < 3) return null;
  const segmenter = new Intl.Segmenter(input.language, { granularity: 'sentence' });
  let parts = value.parts;
  if (lesson === 'core' && Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string') {
    // Qwen sometimes puts both sentences in one field. Preserve the entire answer.
    parts = Array.from(segmenter.segment(parts[0]), item => item.segment.trim());
  }
  if (!Array.isArray(parts) || (lesson === 'steps' ? parts.length < 3 || parts.length > 5 :
      parts.length !== (lesson === 'example' ? 3 : 2))) return null;
  if (parts.some(p => typeof p !== 'string' || !compact(p) || /[\0]|[?？؟]\s*$/u.test(p))) return null;
  const sentences = parts.map(p => p.replace(/^\s*(?:[-#*•]+\s+|\d+[.)]\s+)/u, '').replace(/\s+/gu, ' ').trim());
  if (sentences.some(p => !compact(p))) return null;
  const term = lesson === 'concept' && typeof value.term === 'string' ? compact(value.term) : '';
  if (lesson === 'concept') {
    if (!term || !compact(sentences[0]).includes(term)) return null;
    if (!compact(clue).includes(term)) {
      // A unique verbatim occurrence resolves an off-by-one passage number without another inference.
      const matches = sources.filter(row => compact(row.text).includes(term));
      if (term.length < 2 || matches.length !== 1) return null;
      clue = matches[0].text.trim();
    }
  }
  // Inspect completed fields only. Never cut a sentence or stop a model stream early.
  const maxSentences = input.length === 3 || (lesson === 'concept' && input.length !== 1) ? 2 : 1;
  if (sentences.some(s => Array.from(segmenter.segment(s)).length > maxSentences)) return null;
  if (input.language === 'ko') {
    if (sentences.some(s => s.split(/\s+/u).length > [14, 22, 44][(input.length ?? 2) - 1])) return null;
    // The fields become consecutive sentences in one bubble, without headings.
    // Prefer the requested conversational style, but keep complete declarative answers.
    if (sentences.some(s => !/(?:요[.!。]?|[가-힣]다[.。])$/u.test(s))) return null;
    const example = /예를\s*들|예컨대|가령|가정해|가정하|가정할|가정해요|라고\s*해\s*볼|다고\s*해\s*볼/;
    if (lesson === 'example' && !example.test(sentences[0])) return null;
    if (lesson !== 'example' && sentences.some(s => example.test(s))) return null;
    sentences.forEach((s, i) => { if (s.endsWith('요')) sentences[i] += '.'; });
  }
  if (new Set(sentences.map(compact)).size !== sentences.length) return null;
  const text = lesson === 'steps' ? sentences.map((s, i) => (i + 1) + '. ' + s).join('\n') : sentences.join(' ');
  try { assertBookBotAnswerText(text); } catch { return null; }
  if (input.language === 'ko' && !/[가-힣]/.test(text)) return null;
  if (compact(current).includes(compact(text)) || previous.some(p => compact(p) === compact(text))) return null;
  if (!readable(text, input.language, { current, sparse: false, excerpts: [], book: '', chapters: [], previous })) return null;
  const used = keptGuides(value.used, ids).map(id => id.slice(1));
  return { text, meta: { lesson, clue, ...(used.length && { used }) } };
}
