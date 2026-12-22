import { isLineId, PAGE_SPEECH_PATH, parseStoredPageSpeechScript } from './speech.js';

export const PAGE_SUMMARY_PATH = `${PAGE_SPEECH_PATH}/summary`;

export type SummaryPage = { folder: string; filename: string; pageIndex: number };
export type PageSummary = {
  context: string;
  scriptRevision: string;
  sentences: string[];
  lineIds: string[];
  audioReady?: string[];
};
export type SummaryStatus = {
  missing: number[];
  context: string;
  summary: PageSummary | null;
};

export function parseSummary(value: unknown): PageSummary | null {
  const script = parseStoredPageSpeechScript(value, true);
  if (!script?.sentences?.length || !script.lineIds || !isLineId(script.scriptRevision) ||
    !value || typeof value !== 'object' || !('context' in value) ||
    typeof value.context !== 'string' || !/^[a-f0-9]{64}$/.test(value.context)) return null;
  return { context: value.context, scriptRevision: script.scriptRevision, sentences: script.sentences,
    lineIds: script.lineIds, audioReady: script.audioReady };
}
