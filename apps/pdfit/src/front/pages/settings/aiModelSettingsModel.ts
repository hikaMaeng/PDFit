import { isEmbeddingModel, type DefaultAiModels, type DefaultAiModelUpdate, type EmbeddingModel, type LanguageModelCandidate } from '@pdfit/pdfit/common/protocol/embedding-search';
import { isAiMediaModel, isAiModelConcurrency, isAiModelTimeoutMinutes, legacyMediaModels, type AiMediaModel, type AiMediaModelRole, type DefaultAiModelRole } from '@pdfit/pdfit/common/protocol/ai-model';
import { readDefaultAiModels, updateDefaultAiModel, type AiServer } from '../../api/settings';

export class SettingsModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getVersion = () => this.version;
  protected emit() { this.version += 1; this.listeners.forEach((listener) => listener()); }
}

type LimitField = 'concurrency' | 'timeoutMinutes';

export class DefaultModelsModel extends SettingsModel {
  defaults: DefaultAiModels | null = null;
  private readonly limitDrafts: Record<LimitField, Partial<Record<DefaultAiModelRole, string>>> = {
    concurrency: {}, timeoutMinutes: {},
  };
  pending = false;
  error = false;

  async load() {
    this.pending = true;
    this.emit();
    try { this.defaults = await readDefaultAiModels(); this.error = false; }
    catch { this.error = true; }
    finally { this.pending = false; this.emit(); }
  }

  limitValue(role: DefaultAiModelRole, field: LimitField) {
    return this.limitDrafts[field][role] ?? String(this.defaults?.[field][role] ?? '');
  }

  editLimit(role: DefaultAiModelRole, field: LimitField, value: string) {
    this.limitDrafts[field][role] = value;
    this.emit();
  }

  async saveLimits(role: DefaultAiModelRole) {
    if (!this.defaults) return;
    const concurrency = Number(this.limitValue(role, 'concurrency'));
    const timeoutMinutes = Number(this.limitValue(role, 'timeoutMinutes'));
    if (!isAiModelConcurrency(concurrency) || !isAiModelTimeoutMinutes(timeoutMinutes)) return;
    const changedTimeout = timeoutMinutes !== this.defaults.timeoutMinutes[role];
    if (concurrency !== this.defaults.concurrency[role]) {
      await this.update({ role, concurrency, ...(changedTimeout && { timeoutMinutes }) });
    } else if (changedTimeout) await this.update({ role, timeoutMinutes });
  }

  async update(update: DefaultAiModelUpdate) {
    if (this.pending) return;
    this.pending = true;
    this.error = false;
    this.emit();
    try {
      this.defaults = await updateDefaultAiModel(update);
      if (update.choice === undefined) {
        delete this.limitDrafts.concurrency[update.role];
        delete this.limitDrafts.timeoutMinutes[update.role];
      }
    }
    catch { this.error = true; }
    finally { this.pending = false; this.emit(); }
  }
}

export class CandidateDraft extends SettingsModel {
  llm: LanguageModelCandidate[] = [];
  embedding: EmbeddingModel[] = [];
  media: AiMediaModel[] = [];
  private legacyEmbedding = '';

  reset(server?: AiServer | null) {
    this.llm = [...(server?.llmCandidates ?? [])];
    this.embedding = [...(server?.embeddingCandidates ?? [])];
    this.legacyEmbedding = server?.models.embedding ?? '';
    this.media = [...(server?.mediaCandidates ?? legacyMediaModels(server?.models ?? {}))];
    this.emit();
  }

  addLlm() { this.llm.push({ name: '' }); this.emit(); }
  setLlm(index: number, name: string) { this.llm[index] = { ...this.llm[index], name }; this.emit(); }
  removeLlm(index: number) { this.llm.splice(index, 1); this.emit(); }

  addEmbedding() {
    this.embedding.push({ name: this.embedding.length ? '' : this.legacyEmbedding, dimensions: 0, indexDimensions: 0,
      embeddingConcurrency: 1, maxInputTokens: 512, matryoshka: false, revision: '', documentPrefix: '', queryPrefix: '' });
    this.emit();
  }

  setEmbedding(index: number, values: Partial<EmbeddingModel>) {
    this.embedding[index] = { ...this.embedding[index], ...values };
    this.emit();
  }

  removeEmbedding(index: number) { this.embedding.splice(index, 1); this.emit(); }

  addMedia(role: AiMediaModelRole) { this.media.push({ role, name: '' }); this.emit(); }

  setMediaName(index: number, name: string) {
    this.media[index] = { ...this.media[index], name };
    this.emit();
  }

  setMediaVoice(index: number, voice: string) {
    const model = this.media[index];
    if (model.role !== 'tts') return;
    this.media[index] = { ...model, voice };
    this.emit();
  }

  removeMedia(index: number) { this.media.splice(index, 1); this.emit(); }

  get valid() {
    return this.llm.every(({ name }) => name.trim() && name.length <= 300 && !name.includes('\0'))
      && this.embedding.every(isEmbeddingModel) && this.media.every(isAiMediaModel);
  }
}
