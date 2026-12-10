import { isEmbeddingModel, type DefaultAiModels, type DefaultAiModelUpdate, type EmbeddingModel, type LanguageModelCandidate } from '@pdfit/pdfit/common/protocol/embedding-search';
import { isAiMediaModel, isAiModelConcurrency, legacyMediaModels, type AiMediaModel, type AiMediaModelRole, type DefaultAiModelRole } from '@pdfit/pdfit/common/protocol/ai-model';
import { readDefaultAiModels, updateDefaultAiModel, type AiServer } from '../../api/settings';

class SettingsModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getVersion = () => this.version;
  protected emit() { this.version += 1; this.listeners.forEach((listener) => listener()); }
}

export class DefaultModelsModel extends SettingsModel {
  defaults: DefaultAiModels | null = null;
  private readonly concurrencyDrafts: Partial<Record<DefaultAiModelRole, string>> = {};
  pending = false;
  error = false;

  async load() {
    this.pending = true;
    this.emit();
    try { this.defaults = await readDefaultAiModels(); this.error = false; }
    catch { this.error = true; }
    finally { this.pending = false; this.emit(); }
  }

  concurrencyValue(role: DefaultAiModelRole) {
    return this.concurrencyDrafts[role] ?? String(this.defaults?.concurrency[role] ?? '');
  }

  editConcurrency(role: DefaultAiModelRole, value: string) {
    this.concurrencyDrafts[role] = value;
    this.emit();
  }

  async saveConcurrency(role: DefaultAiModelRole) {
    const concurrency = Number(this.concurrencyValue(role));
    if (isAiModelConcurrency(concurrency) && concurrency !== this.defaults?.concurrency[role]) {
      await this.update({ role, concurrency });
    }
  }

  async update(update: DefaultAiModelUpdate) {
    if (this.pending) return;
    this.pending = true;
    this.error = false;
    this.emit();
    try {
      this.defaults = await updateDefaultAiModel(update);
      if (update.concurrency !== undefined) delete this.concurrencyDrafts[update.role];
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
