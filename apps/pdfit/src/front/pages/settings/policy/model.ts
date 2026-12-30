import { defaultInferencePolicy, INFERENCE_POLICY_ROUTE, parseInferencePolicy, type InferencePolicy } from '@pdfit/pdfit/common/protocol/ai-model';
import { SettingsModel } from '../aiModelSettingsModel';

const path = '/api/settings' + INFERENCE_POLICY_ROUTE;

function form(policy: InferencePolicy) {
  return {
    systemPrompt: policy.systemPrompt, suppressHan: policy.suppressHan, hanBias: String(policy.hanBias),
    temperature: String(policy.temperature ?? ''), reasoning: String(policy.reasoning ?? ''),
    modelBias: JSON.stringify(policy.modelBias, null, 2),
  };
}

export class PolicyModel extends SettingsModel {
  draft = form(defaultInferencePolicy);
  private original?: string;
  busy = false;
  status?: 'saved' | 'failed';

  get loaded() { return this.original !== undefined; }
  get changed() { return this.loaded && this.original !== JSON.stringify(this.draft); }
  get parsed() {
    const { temperature, reasoning, hanBias, modelBias } = this.draft;
    try {
      return parseInferencePolicy({ ...this.draft, hanBias: Number(hanBias),
        temperature: temperature === '' ? null : Number(temperature),
        reasoning: reasoning === '' ? null : reasoning === 'true', modelBias: JSON.parse(modelBias || '{}') });
    } catch { return null; }
  }

  edit(patch: Partial<typeof this.draft>) {
    Object.assign(this.draft, patch);
    this.status = undefined;
    this.emit();
  }

  reset() { this.edit(form(defaultInferencePolicy)); }

  async sync(save = false) {
    if (this.busy || (save && (!this.changed || !this.parsed))) return;
    this.busy = true;
    this.status = undefined;
    this.emit();
    try {
      const response = await fetch(path, save ? {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.parsed),
      } : { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const policy = parseInferencePolicy(await response.json());
      if (!policy) throw new Error();
      this.draft = form(policy);
      this.original = JSON.stringify(this.draft);
      if (save) this.status = 'saved';
    } catch { this.status = 'failed'; }
    finally { this.busy = false; this.emit(); }
  }
}
