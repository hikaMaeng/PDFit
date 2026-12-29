import { type DefaultAiModels, type DefaultAiModelUpdate } from '@pdfit/pdfit/common/protocol/embedding-search';
import { isAiModelConcurrency, isAiModelTimeoutMinutes, type DefaultAiModelRole } from '@pdfit/pdfit/common/protocol/ai-model';
import { readDefaultAiModels, updateDefaultAiModel } from '../../api/settings';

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

  async load(read = readDefaultAiModels) {
    this.pending = true;
    this.emit();
    try { this.defaults = await read(); this.error = false; }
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
