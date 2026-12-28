import { isAiMediaModel, MEDIA_MODEL_ROLES, type AiMediaModel } from '@pdfit/pdfit/common/protocol/ai-model';
import { isEmbeddingModel, isLanguageModel, type AiServer, type AiServerInput, type EmbeddingModel,
  type LanguageModelCandidate } from '@pdfit/pdfit/common/protocol/embedding-search';
import { AiServerSaveError, createAiServer, updateAiServer } from '../../../api/settings';
import { type DefaultModelsModel, SettingsModel } from '../aiModelSettingsModel';
import { settingsKeys as keys } from '../resource';

export const modelRoles = ['llm', 'embedding', ...MEDIA_MODEL_ROLES] as const;
export type ModelRole = typeof modelRoles[number];
export type ModelDraft = ({ role: 'llm' } & LanguageModelCandidate) | ({ role: 'embedding' } & EmbeddingModel) | AiMediaModel;

export function validDraft(row: ModelDraft) {
  return row.role === 'llm' ? isLanguageModel(row) : row.role === 'embedding' ? isEmbeddingModel(row) : isAiMediaModel(row);
}

function replaceRow<T extends { id?: string }>(rows: T[], item: T, remove: boolean): T[] {
  if (!item.id) return [...rows, item];
  return rows.flatMap(row => row.id !== item.id ? [row] : remove ? [] : [item]);
}

// Merge only the submitted row into the last acknowledged list. Unsubmitted drafts never enter a PATCH.
export function modelPatch(server: AiServer, draft: ModelDraft, remove: boolean): Partial<AiServerInput> {
  if (draft.role === 'llm') {
    const { role, ...row } = draft;
    return { llmCandidates: replaceRow(server.llmCandidates, row, remove) };
  }
  if (draft.role === 'embedding') {
    const { role, ...row } = draft;
    return { embeddingCandidates: replaceRow(server.embeddingCandidates, row, remove) };
  }
  const media = !remove && draft.useForEdits
    ? server.mediaCandidates.map(row => row.useForEdits ? { ...row, useForEdits: false } : row)
    : server.mediaCandidates;
  return { mediaCandidates: replaceRow(media, draft, remove) };
}

export class CommonDraft extends SettingsModel {
  name: string;
  type: AiServer['type'];
  url: string;
  headers: [string, string][];
  dirty = false;
  constructor(server?: AiServer) {
    super();
    this.name = server?.name ?? '';
    this.type = server?.type ?? 'openai-compat';
    this.url = server?.url ?? '';
    this.headers = Object.entries(server?.headers ?? {});
  }
  change() { this.dirty = true; this.emit(); }
  get validHeaders() {
    const names = this.headers.map(([key]) => key.trim().toLowerCase());
    return names.every(Boolean) && new Set(names).size === names.length;
  }
  get input(): AiServerInput {
    return { name: this.name.trim(), type: this.type, url: this.url.trim(),
      headers: Object.fromEntries(this.headers.map(([k, v]) => [k.trim(), v])) };
  }
}

export class ModelDrafts extends SettingsModel {
  private drafts = new Map<ModelRole, ModelDraft>();
  current(role: ModelRole) { return this.drafts.get(role); }
  edit(row: ModelDraft) { this.drafts.set(row.role, { ...row }); this.emit(); }
  change(values: Partial<ModelDraft>, row: ModelDraft) { Object.assign(row, values); this.emit(); }
  cancel(role: ModelRole) { this.drafts.delete(role); this.emit(); }
  add(role: ModelRole, server: AiServer) {
    if (role === 'embedding') {
      this.edit({ role, name: server.embeddingCandidates.length ? '' : server.models.embedding ?? '',
        dimensions: 0, indexDimensions: 0, embeddingConcurrency: 1, maxInputTokens: 512,
        matryoshka: false, revision: '', documentPrefix: '', queryPrefix: '' });
    } else if (role === 'llm') this.edit({ role, name: '', contextTokens: null });
    else this.edit({ role, name: '' });
  }
}

export class ServerEditor extends SettingsModel {
  readonly common: CommonDraft;
  readonly drafts = new ModelDrafts();
  pending = false;
  error?: typeof keys[keyof typeof keys];
  constructor(public server: AiServer | undefined, readonly defaults: DefaultModelsModel, private readonly saved: (server: AiServer) => void) {
    super();
    this.common = new CommonDraft(server);
  }

  async save(row?: ModelDraft, remove = false, clearDefault = false) {
    if (this.pending || (row && (!this.server || (!remove && !validDraft(row))))) return;
    const input = row && this.server ? modelPatch(this.server, row, remove) : this.common.input;
    this.pending = true;
    this.error = undefined;
    this.emit();
    try {
      this.server = this.server
        ? await updateAiServer(this.server.id, { ...input, expectedVersion: this.server.connectionVersion,
          ...(remove && clearDefault && row?.role === 'embedding' && { removeDefaultEmbeddingId: row.id }) })
        : await createAiServer(this.common.input);
      if (row) this.drafts.cancel(row.role);
      else this.common.dirty = false;
      this.saved(this.server);
      if (remove && row?.role === 'embedding') await this.defaults.load();
    } catch (error) {
      const role = error instanceof AiServerSaveError ? error.activeRole : undefined;
      this.error = (error instanceof AiServerSaveError && error.stale) || (remove && role === 'embedding') ? keys.stale
        : role === 'embedding' ? keys.activeEmbeddingConflict : role === 'llm' ? keys.activeLlmConflict
          : role ? keys.activeMediaConflict : keys.serverSaveError;
    } finally { this.pending = false; this.emit(); }
  }
}
