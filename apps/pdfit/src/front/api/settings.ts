import { DEFAULT_AI_MODELS_ROUTE, parseDefaultAiModels, type DefaultAiModelUpdate, type DefaultAiModels, type EmbeddingModel, type LanguageModelCandidate } from '@pdfit/pdfit/common/protocol/embedding-search';
import { DEFAULT_AI_MODEL_ROLES, type AiMediaModel, type AiServerModels, type DefaultAiModelRole } from '@pdfit/pdfit/common/protocol/ai-model';

// ─── 공유 타입 ─────────────────────────────────────────────────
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

export async function readDefaultAiModels(): Promise<DefaultAiModels> {
  const res = await fetch('/api/settings' + DEFAULT_AI_MODELS_ROUTE);
  if (!res.ok) throw new Error('Could not load default AI models');
  return parseDefaultAiModels(await res.json());
}

export async function updateDefaultAiModel(update: DefaultAiModelUpdate): Promise<DefaultAiModels> {
  const res = await fetch('/api/settings' + DEFAULT_AI_MODELS_ROUTE, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update),
  });
  if (!res.ok) throw new Error('Could not select the default AI model');
  return parseDefaultAiModels(await res.json());
}

// ─── AI 서버 API ───────────────────────────────────────────────
export async function listAiServers(): Promise<AiServer[]> {
  const res = await fetch('/api/settings/ai-servers');
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export class AiServerSaveError extends Error {
  constructor(readonly activeRole?: DefaultAiModelRole) { super('AI server settings could not be saved'); }
}

async function checkSaveResponse(response: Response): Promise<void> {
  if (response.ok) return;
  if (response.status === 409) {
    const body = await response.json().catch(() => null);
    throw new AiServerSaveError(DEFAULT_AI_MODEL_ROLES.find((role) => role === body?.role));
  }
  throw new AiServerSaveError();
}

export async function createAiServer(input: AiServerInput): Promise<{ id: number }> {
  const res = await fetch('/api/settings/ai-servers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  await checkSaveResponse(res);
  return res.json();
}

export async function updateAiServer(
  id: number,
  input: Partial<AiServerInput>
): Promise<void> {
  const res = await fetch(`/api/settings/ai-servers/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  await checkSaveResponse(res);
}

export async function deleteAiServer(id: number): Promise<void> {
  const res = await fetch(`/api/settings/ai-servers/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(await res.text());
}
