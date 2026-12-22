import { PAGE_SUMMARY_PATH, parseSummary, type SummaryPage, type SummaryStatus } from '../../common/protocol/ocr/summary.js';
import { parsePageSpeechError, type PageSpeechError } from '../../common/protocol/ocr/speech.js';
import { readServerSentData } from '../../common/protocol/server-sent-data.js';
import { pageRevisionHeaders } from './pageRevision.js';

export type SummaryOperation = 'loading' | 'generating' | 'saving';
export async function requestSummary(page: SummaryPage, fileRevision: string | null | undefined,
  signal: AbortSignal, action: SummaryOperation, status?: SummaryStatus, text?: string):
  Promise<SummaryStatus | PageSpeechError> {
  const response = await fetch(action === 'loading' ? `${PAGE_SUMMARY_PATH}/status` : PAGE_SUMMARY_PATH, {
    method: action === 'saving' ? 'PUT' : 'POST', signal,
    headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(fileRevision) },
    body: JSON.stringify({ ...page, context: status?.context, expected: status?.summary?.scriptRevision ?? null, text }),
  });
  if (!response.ok) return parsePageSpeechError(await response.json()) ?? 'extraction_failed';
  if (action === 'generating') {
    if (!response.body) return 'extraction_failed';
    for await (const data of readServerSentData(response.body, signal)) {
      const event = JSON.parse(data);
      if (event.type === 'error') return parsePageSpeechError(event) ?? 'extraction_failed';
      if (event.type === 'done') return requestSummary(page, fileRevision, signal, 'loading');
    }
    return 'extraction_failed';
  }
  const body = await response.json();
  const summary = parseSummary(body.summary);
  if ((body.summary !== null && !summary) || !Array.isArray(body.missing) ||
    !body.missing.every(Number.isSafeInteger) || typeof body.context !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.context)) return 'extraction_failed';
  return { missing: body.missing, context: body.context, summary };
}
