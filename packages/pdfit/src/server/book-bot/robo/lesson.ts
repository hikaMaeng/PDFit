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

function teachingPrompt(input: RoboInput) {
  const depth = (input.depth ?? 2) - 1;
  const ko = input.language === 'ko';
  return (ko ? [
    '독자가 지금 읽는 문단에서 헷갈릴 만한 관계 하나를 골라요. 첫 문장을 읽고 생기는 의문에 바로 다음 문장이 답해야 해요. 다른 주제로 넘어가거나 용어를 나열하지 마세요.',
    '핵심 설명에서는 먼저 무엇이 어떤 조건에서 달라지는지 말해요. 이어서 같은 대상의 이유, 작동 방식, 구별 기준 중 본문이 뒷받침하는 한 가지를 설명해요. 근거에 이유가 없으면 지어내지 말고 그 관계를 어디에 쓰는지 보여 줘요.',
    '여러 방법이 나오면 한 방법에 집중해요. 비교가 필요하면 두 방법에 같은 기준을 적용해요. 수식이 핵심이면 기호를 읽어 주기보다 어떤 값이 바뀌면 무엇이 달라지는지 설명해요.',
    '말투는 독자 옆에서 설명하는 해요체로 써요. 첫 문장에서 대상을 직접 부르고 “이 페이지에서는”, “중요해요” 같은 소개와 감탄은 빼요. 전문 용어와 외국어 표기는 본문을 따라요.',
    ['처음 배우는 독자에게 낯선 용어는 쉬운 말로 풀고 관찰할 수 있는 결과를 먼저 알려 줘요.',
      '기본 용어를 아는 독자가 원리를 적용할 때 어떤 기준으로 판단할지 알려 줘요.',
      '숙련된 독자가 놓치기 쉬운 전제, 예외, 적용 한계를 근거가 있을 때 정확히 짚어요.'][depth],
    '문장 연결 예시로만 참고해요. “평균은 극단적으로 큰 값 하나에도 올라가요. 모든 값을 더한 뒤 개수로 나누기 때문이에요.” 예시의 소재나 수치를 답에 가져오지 마세요.',
  ] : [
    'Teach one relationship that could confuse a reader. Each sentence should answer a question raised by the preceding one. Avoid lists of unrelated facts.',
    'For a core lesson, state what changes under which condition. Follow with the mechanism, a distinction, or an application supported by the same passage. Never invent a cause.',
    'Compare on one shared criterion. For a formula, describe how the quantities are related. Use the terminology in the passage, without introductions or praise.',
    ['Explain unfamiliar terms in everyday language and lead with an observable effect.',
      'Give a practical criterion for applying the rule.',
      'Identify a precise assumption, exception or boundary when the passage supports it.'][depth],
  ]).join('\n');
}

export function lessonPrompt(input: RoboInput, opening: boolean) {
  const ko = input.language === 'ko';
  return [
    teachingPrompt(input),
    opening ? (ko
      ? '핵심 설명 하나를 정확히 두 문장으로 써요. parts의 각 칸에 문장을 하나씩 넣어요. source는 근거 문단 번호예요. {"kind":"core","source":1,"parts":["원리…요.","이유…요."]}'
      : 'Teach one rule from the page and why it matters. Use its passage number and two short sentences. {"kind":"core","source":1,"parts":["Rule.","Reason."]}')
    : ko ? '설명은 {"kind":"core","source":1,"parts":["…요.","…요."]}처럼 써. source는 근거 문단 번호, parts는 보통 두 문장이야. 각 문장을 자연스러운 한국어 해요체로 쓰고 “요.”로 끝내. concept만 term도 넣어. example은 가정, 적용, 결과 세 칸으로 써. 다른 유형에서 가상의 예를 만들지 마.'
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
