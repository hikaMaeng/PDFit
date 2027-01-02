import { assertBookBotAnswerText } from '../answerText.js';

const voices = ['notice', 'play', 'try'] as const;
const question = /[?？؟]/u;

export function oneIdea(answer: string, language: string) {
  assertBookBotAnswerText(answer);
  const plain = answer.trim().replace(/^[-*•]\s+/, '').replace(/\s+/g, ' ');
  const [first] = new Intl.Segmenter(language, { granularity: 'sentence' }).segment(plain);
  const sentence = first?.segment.trim().replace(/([?!？！])[.。]+$/u, '$1');
  if (!sentence || !/[\p{L}\p{N}]/u.test(sentence) || sentence.length > 300) throw new Error('Invalid idea');
  return sentence;
}

export const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function triples(s: string) {
  const text = compact(s);
  const parts = new Set<string>();
  for (let i = 2; i < text.length; i++) parts.add(text.slice(i - 2, i + 1));
  return parts;
}

// Prefer an underused part of this page, even if it falls beyond the initial OCR window.
export function readingFocus(text: string, language: string, previous: string[], turn: number, windowSize = 2600) {
  const sentences = new Intl.Segmenter(language, { granularity: 'sentence' }).segment(text);
  const passages: { start: number; text: string }[] = [];
  for (const { segment, index } of sentences) {
    const last = passages.at(-1);
    if (last && last.text.length < 75 && last.text.length + segment.length < 220) last.text += segment;
    else passages.push({ start: index, text: segment });
  }
  const usable = passages.filter(row => compact(row.text).length >= 16);
  if (!usable.length) return { current: text.slice(0, windowSize) };
  const covered = new Set(previous.flatMap(line => [...triples(line)]));
  const ranked = usable.map((row, i) => {
    const parts = triples(row.text);
    const hits = [...parts].filter(part => covered.has(part)).length;
    const order = (i - turn % usable.length + usable.length) % usable.length;
    return { ...row, score: hits / parts.size + .03 * order / usable.length };
  });
  const best = ranked.sort((a, b) => a.score - b.score)[0];
  const start = Math.max(0, Math.min(best.start - Math.floor(windowSize / 3), text.length - windowSize));
  return { current: text.slice(start, start + windowSize), focus: best.text.slice(0, 220).trim() };
}

/** The window of a page that still holds `clue`, for asking a missed quiz again. Null when the clue is gone. */
export function cluePassage(text: string, clue: string, language: string) {
  const key = compact(clue);
  if (key.length < 2) return null;
  let start = text.indexOf(clue);
  if (start >= 0) start = Math.max(0, Math.min(start - 900, text.length - 2600));
  else for (let i = 0; i < text.length && start < 0; i += 1300) if (compact(text.slice(i, i + 2600)).includes(key)) start = i;
  if (start < 0) return null;
  const current = text.slice(start, start + 2600);
  for (const { segment } of new Intl.Segmenter(language, { granularity: 'sentence' }).segment(current)) {
    if (compact(segment).includes(key)) return { current, focus: segment.slice(0, 220).trim() };
  }
  return { current, focus: clue.trim().slice(0, 220) };
}

export type Evidence = {
  current: string; sparse: boolean; book: string; excerpts: { text: string }[];
  focus?: string; section?: string; chapters: string[]; previous: string[];
};

export function readable(line: string, language: string, evidence: Evidence) {
  if (language !== 'ko') return true;
  const sources = [evidence.current, ...evidence.excerpts.map(row => row.text), evidence.book,
    evidence.section ?? '', ...evidence.chapters].map(compact);
  const foreign = line.match(/[a-zA-Z]{3,}|[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Cyrillic}]+/gu) ?? [];
  if (foreign.some(word => !/^[A-Z]+$/.test(word) && !sources.some(s => s.includes(compact(word))))) return false;
  const frequency = line.match(/다들|누구나|대부분|흔히|흔한 일|흔해|십중팔구/gu);
  if (frequency?.some(word => !evidence.current.includes(word))) return false;
  const clauses = line.matchAll(/(?:제|약관\s*|계약서?\s*|법\s*)(\d+조(?:\s*제?\d+항)?)/gu);
  return !Array.from(clauses).some(([, clause]) => !sources.some(s => s.includes(compact(clause))));
}

export type Candidate = { line: string; voice: (typeof voices)[number]; clue: string; used: string[] };

/** The ids of `guides` that a reply claims to have kept. Models also answer with a bare string; anything else is dropped. */
export const keptGuides = (used: unknown, guides: string[] = []) =>
  [...new Set((Array.isArray(used) ? used : [used]).map(id => typeof id === 'string' ? id.trim() : ''))].filter(id => guides.includes(id));

/**
 * `guides` are the ids sent to the writer. `used` keeps only those ids. It never rejects a line or changes the score.
 * `limit` is the share of a line that may repeat an earlier bubble.
 */
export function rankIdeas(answer: string, language: string, evidence: Evidence, seed: number, mode?: 'idea' | 'question',
  guides: string[] = [], limit = .48): Candidate[] {
  const { previous } = evidence;
  const sources = [evidence.current, ...evidence.excerpts.map(row => row.text), evidence.book,
    evidence.section ?? '', ...evidence.chapters].map(compact);
  const prior = previous.map(triples);
  const recentQuestion = previous.slice(0, 2).some(line => question.test(line));
  const raw = answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  const choices = JSON.parse(raw);
  const focus = compact(evidence.focus ?? '');
  const ranked: (Candidate & { score: number })[] = [];
  for (const voice of voices) {
    const item = choices[voice];
    if (typeof item?.line !== 'string' || /^[\[{<`]/.test(item.line.trim())) continue;
    const clue = typeof item.clue === 'string' ? compact(item.clue) : '';
    if (clue.length < 2 || !sources.some(source => source.includes(clue))) continue;
    if (!evidence.sparse && !sources[0].includes(clue)) continue;
    if (evidence.sparse && evidence.excerpts.length && !sources.slice(1, 1 + evidence.excerpts.length).some(s => s.includes(clue))) continue;
    let line: string;
    try { line = oneIdea(item.line, language); } catch { continue; }
    if (!readable(line, language, evidence)) continue;
    if (language === 'ko' && (!/[가-힣]/.test(line) || line.length > 78 || /(?:대목|부분|것이다|해야 한다)[.。]?$/.test(line))) continue;
    if (language === 'ko' && (/\d+\s*(?:쪽|페이지|장(?:에서|에|의|\s)|절(?:에서|에|의|\s))/u.test(line) || /(?:아니다|이다|한다|된다|있다|없다)[.。]?$/u.test(line))) continue;
    if (language === 'ko' && mode === 'question' && /(?:잖아|그렇지|맞지|아니야|않겠어)[?？]$/u.test(line)) continue;
    if (language === 'ko' && mode === 'idea' && /는다[.。]?$/u.test(line)) continue;
    if (mode && /[?？؟]$/u.test(line) !== (mode === 'question')) continue;
    const parts = triples(line);
    if (parts.size < 4 || sources.some(s => s.includes(compact(line)))) continue;
    const overlap = Math.max(0, ...prior.map(old => {
      let common = 0;
      for (const part of parts) if (old.has(part)) common++;
      return common / Math.max(1, Math.min(parts.size, old.size));
    }));
    if (overlap > limit || (!mode && recentQuestion && question.test(line))) continue;
    let score = (voice === voices[seed % voices.length] ? 1 : 0) - overlap * 5;
    if (focus.includes(clue)) score += 2;
    if (previous[0]?.endsWith(line.slice(-4))) score -= 1;
    if (line.length > 85) score -= 1;
    ranked.push({ score, line, voice, clue: item.clue.trim().slice(0, 200), used: keptGuides(item.used, guides) });
  }
  if (!ranked.length) throw new Error('No distinct reading idea');
  return ranked.sort((a, b) => b.score - a.score).map(({ score: _, ...item }) => item);
}
