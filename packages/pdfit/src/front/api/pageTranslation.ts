import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { PAGE_TRANSLATION_LANGUAGES_PATH, PAGE_TRANSLATION_ORIGIN_HEADER, PAGE_TRANSLATION_PATH, parseSavedTranslation, parseTranslationEvent, parseTranslationLanguages,
  parseTranslationPageResponse, type TranslationBook, type TranslationEvent, type TranslationLanguageChange,
  type TranslationPage, type TranslationRequest, type TranslationResultEdit } from '../../common/protocol/page-translation/index.js';
import { readServerSentData } from '../../common/protocol/server-sent-data.js';
import { pageRevisionHeaders } from './pageRevision.js';

export async function getPageTranslation({ folder, filename, page }: TranslationPage, signal: AbortSignal, revision?: string | null) {
  const query = new URLSearchParams({ folder, filename, page: String(page) });
  const response = await fetch(`${PAGE_TRANSLATION_PATH}?${query}`, { cache: 'no-store', headers: pageRevisionHeaders(revision), signal });
  if (!response.ok) throw new Error(`Translation lookup failed (${response.status}).`);
  const result = parseTranslationPageResponse(await response.json());
  if (!result) throw new Error('Invalid page translation response.');
  return result;
}

export async function savePageTranslation({ folder, filename, page }: TranslationPage, edit: TranslationResultEdit,
  revision: string | null | undefined, signal: AbortSignal, origin: string) {
  const query = new URLSearchParams({ folder, filename, page: String(page) });
  const response = await fetch(`${PAGE_TRANSLATION_PATH}?${query}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', [PAGE_TRANSLATION_ORIGIN_HEADER]: origin, ...pageRevisionHeaders(revision) },
    body: JSON.stringify(edit), signal,
  });
  if (response.status === 409) {
    const { code }: { code?: unknown } = await response.json();
    return { error: code === 'busy' || code === 'result_changed' ? code : 'page_changed' } as const;
  }
  if (!response.ok) throw new Error(`Translation result could not be saved (${response.status}).`);
  const translation = parseSavedTranslation(await response.json());
  if (!translation) throw new Error('Invalid saved translation response.');
  return { translation } as const;
}

export async function setTranslationLanguage({ folder, filename }: TranslationBook, change: TranslationLanguageChange, origin: string) {
  const query = new URLSearchParams({ folder, filename });
  const response = await fetch(`${PAGE_TRANSLATION_PATH}${PAGE_TRANSLATION_LANGUAGES_PATH}?${query}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', [PAGE_TRANSLATION_ORIGIN_HEADER]: origin }, body: JSON.stringify(change), signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Language preference could not be saved (${response.status}).`);
  const result = parseTranslationLanguages(await response.json());
  if (!result) throw new Error('Invalid translation language response.');
  return result;
}

export async function translatePage(request: TranslationRequest, revision: string | null | undefined,
  signal: AbortSignal, onEvent: (event: TranslationEvent) => void, origin: string) {
  const response = await fetch(PAGE_TRANSLATION_PATH, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: AI_MODEL_EVENT_STREAM, [PAGE_TRANSLATION_ORIGIN_HEADER]: origin, ...pageRevisionHeaders(revision) },
    body: JSON.stringify(request), signal,
  });
  if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith(AI_MODEL_EVENT_STREAM)) {
    throw new Error(`Translation request failed (${response.status}).`);
  }
  for await (const data of readServerSentData(response.body)) {
    const event = parseTranslationEvent(JSON.parse(data));
    if (!event) throw new Error('Invalid translation stream event.');
    onEvent(event);
    if (event.type === 'saved' || event.type === 'error') return;
  }
  throw new Error('Translation stream ended before saving.');
}
