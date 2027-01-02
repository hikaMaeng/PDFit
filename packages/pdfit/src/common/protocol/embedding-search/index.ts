import { BOOK_BOT_MIN_CONTEXT_TOKENS, isBookBotContextTokens } from '../book-bot/index.js';
import { isTemperature, type ChatSettings, type AiMediaModel, type AiServerModels, DEFAULT_AI_MODEL_ROLES, isAiModelConcurrency, isAiModelTimeoutMinutes, type DefaultAiModelConcurrency, type DefaultAiModelRole, type DefaultMediaModelRole } from '../ai-model/index.js';

export const SEMANTIC_SEARCH_PATH = '/api/search/semantic';
export const SEMANTIC_BOOK_SEARCH_PATH = '/book';
export const SEMANTIC_SCOPES = ['page-ocr', 'clip-ocr', 'clip-memo', 'book-comment'] as const;
export type SemanticScope = typeof SEMANTIC_SCOPES[number];

export interface EmbeddingModel {
  id?: string;
  name: string;
  dimensions: number;
  indexDimensions: number;
  embeddingConcurrency: number;
  maxInputTokens: number;
  matryoshka: boolean;
  revision: string;
  documentPrefix: string;
  queryPrefix: string;
}

export interface LanguageModelCandidate extends ChatSettings {
  id?: string;
  name: string;
  contextTokens?: number | null;
}

// Allow for Bot's fallback token estimate, 4096 answer tokens and at least 1024 prompt tokens.
export function maxReasoningReserve(contextTokens?: number | null) {
  return Math.floor((contextTokens ?? BOOK_BOT_MIN_CONTEXT_TOKENS) * 0.85) - 4096 - 1024;
}

export function isLanguageModel(value: unknown): value is LanguageModelCandidate {
  if (!value || typeof value !== 'object') return false;
  const { id, name, contextTokens, temperature, reasoning, reasoningReserve } = value as Partial<LanguageModelCandidate>;
  return typeof name === 'string' && !!name.trim() && name.length <= 300 && !name.includes('\0')
    && (id === undefined || (typeof id === 'string' && !!id.trim() && id.length <= 100 && !id.includes('\0')))
    && (contextTokens == null || isBookBotContextTokens(contextTokens))
    && (temperature === undefined || isTemperature(temperature))
    && (reasoning === undefined || typeof reasoning === 'boolean')
    && (reasoning === true
      ? typeof reasoningReserve === 'number' && Number.isInteger(reasoningReserve) && reasoningReserve > 0
        && reasoningReserve <= maxReasoningReserve(contextTokens)
      : reasoningReserve === undefined);
}

export const EMBEDDING_TABLES_ROUTE = '/ai-models/embedding-tables';
export interface EmbeddingTable {
  table: string;
  model: string;
  dimensions: number | null;
  indexDimensions: number | null;
  active: boolean;
}

export function parseEmbeddingTables(value: unknown): EmbeddingTable[] {
  const dimension = (n: unknown) => n === null || (Number.isInteger(n) && Number(n) > 0);
  if (!Array.isArray(value) || !value.every(row => row && typeof row.table === 'string' && typeof row.model === 'string'
    && dimension(row.dimensions) && dimension(row.indexDimensions) && typeof row.active === 'boolean')) {
    throw new Error('Invalid embedding tables');
  }
  return value;
}

export type AiServerType = 'lm-studio' | 'openai-compat';

export interface AiServer {
  id: number;
  name: string;
  type: AiServerType;
  url: string;
  headers: Record<string, string>;
  models: AiServerModels;
  requestTimeoutMinutes: number;
  botContextTokens: number | null;
  llmCandidates: LanguageModelCandidate[];
  embeddingCandidates: EmbeddingModel[];
  mediaCandidates: AiMediaModel[];
  connectionVersion: string;
  created_at: number;
  updated_at: number;
}

export interface AiServerInput {
  name: string;
  type: AiServerType;
  url: string;
  headers?: Record<string, string>;
  models?: AiServerModels;
  requestTimeoutMinutes?: number;
  botContextTokens?: number | null;
  llmCandidates?: LanguageModelCandidate[];
  embeddingCandidates?: EmbeddingModel[];
  mediaCandidates?: AiMediaModel[];
}

export type AiServerPatch = Partial<AiServerInput> & { expectedVersion?: string; removeDefaultEmbeddingId?: string };
export interface AiServerSaved { id: number; server: AiServer }

export function parseAiServerSaved(value: unknown): AiServer {
  const result = value as Partial<AiServerSaved> | null;
  const server = result?.server;
  if (!server || !Number.isSafeInteger(server.id) || server.id !== result?.id || typeof server.connectionVersion !== 'string'
    || !Array.isArray(server.llmCandidates) || !Array.isArray(server.embeddingCandidates) || !Array.isArray(server.mediaCandidates)) {
    throw new Error('Invalid saved AI server');
  }
  return server;
}

export interface ModelChoice { serverId: number; modelId: string }
export interface DefaultAiModels extends Record<DefaultMediaModelRole, ModelChoice | null> {
  llm: ModelChoice | null;
  llmExplicit: boolean;
  narration: ModelChoice | null;
  embedding: ModelChoice | null;
  concurrency: DefaultAiModelConcurrency;
  timeoutMinutes: Record<DefaultAiModelRole, number>;
}

export const DEFAULT_AI_MODELS_ROUTE = '/ai-models/defaults';

export type DefaultAiModelUpdate = { role: DefaultAiModelRole } & (
  | { choice: ModelChoice | null; concurrency?: never; timeoutMinutes?: never }
  | { choice?: never; concurrency: number; timeoutMinutes?: number }
  | { choice?: never; concurrency?: never; timeoutMinutes: number });

function isModelChoice(value: unknown): value is ModelChoice | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const { serverId, modelId } = value as Partial<ModelChoice>;
  return typeof serverId === 'number' && Number.isSafeInteger(serverId) && serverId > 0
    && typeof modelId === 'string' && modelId.length > 0 && modelId.length <= 100;
}

export function parseDefaultAiModelUpdate(value: unknown): DefaultAiModelUpdate | null {
  if (!value || typeof value !== 'object') return null;
  const { role, choice, concurrency, timeoutMinutes } = value as Partial<DefaultAiModelUpdate>;
  if (!role || !DEFAULT_AI_MODEL_ROLES.includes(role)) return null;
  if (choice !== undefined) return concurrency === undefined && timeoutMinutes === undefined && isModelChoice(choice) ? { role, choice } : null;
  if (timeoutMinutes !== undefined && !isAiModelTimeoutMinutes(timeoutMinutes)) return null;
  if (isAiModelConcurrency(concurrency)) return { role, concurrency, timeoutMinutes };
  if (concurrency === undefined && timeoutMinutes !== undefined) return { role, timeoutMinutes };
  return null;
}

export function parseDefaultAiModels(value: unknown): DefaultAiModels {
  const settings = value as Partial<DefaultAiModels> | null;
  if (!settings || typeof settings.llmExplicit !== 'boolean'
    || !DEFAULT_AI_MODEL_ROLES.every((role) => isModelChoice(settings[role]) && isAiModelConcurrency(settings.concurrency?.[role])
      && isAiModelTimeoutMinutes(settings.timeoutMinutes?.[role]))) {
    throw new Error('Invalid default AI model settings');
  }
  return settings as DefaultAiModels;
}

export interface SemanticHit {
  id: string;
  scope: SemanticScope;
  folder: string;
  filename: string;
  page: number | null;
  snippet: string;
}

export interface SemanticSearchRequest { q: string; scope?: SemanticScope; limit?: number }
export interface SemanticSearchResult {
  status: 'unconfigured' | 'indexing' | 'ready' | 'unavailable';
  hits: SemanticHit[];
}

export function isSemanticScope(value: unknown): value is SemanticScope {
  return SEMANTIC_SCOPES.some((scope) => scope === value);
}

export function isEmbeddingModel(value: unknown): value is EmbeddingModel {
  if (!value || typeof value !== 'object') return false;
  const model = value as Partial<EmbeddingModel>;
  const integer = (x: unknown, min: number, max: number) => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;
  const text = (x: unknown, max: number) => typeof x === 'string' && x.length <= max && !x.includes('\0');
  return text(model.name, 300) && !!model.name?.trim() && (model.id === undefined || text(model.id, 100))
    && integer(model.dimensions, 1, 16_000) && integer(model.indexDimensions, 1, Math.min(model.dimensions!, 2000))
    && typeof model.matryoshka === 'boolean' && (model.dimensions === model.indexDimensions || model.matryoshka)
    && integer(model.embeddingConcurrency, 1, 64) && integer(model.maxInputTokens, 32, 262_144)
    && text(model.revision, 100) && text(model.documentPrefix, 256) && text(model.queryPrefix, 256)
    && new TextEncoder().encode(model.documentPrefix).length + 12 <= Math.min(512, model.maxInputTokens!)
    && new TextEncoder().encode(model.queryPrefix).length + 12 <= model.maxInputTokens!;
}

export function parseSemanticSearchResult(value: unknown): SemanticSearchResult {
  const result = value as Partial<SemanticSearchResult> | null;
  if (!result || !['unconfigured', 'indexing', 'ready', 'unavailable'].some((status) => status === result.status)
    || !Array.isArray(result.hits) || !result.hits.every((hit) => hit && isSemanticScope(hit.scope) && typeof hit.id === 'string'
      && typeof hit.folder === 'string' && typeof hit.filename === 'string' && typeof hit.snippet === 'string'
      && (hit.page === null || Number.isInteger(hit.page)))) throw new Error('Invalid semantic search response');
  return result as SemanticSearchResult;
}
