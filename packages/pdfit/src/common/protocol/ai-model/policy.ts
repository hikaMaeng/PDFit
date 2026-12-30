import { isTemperature } from './index.js';

export const INFERENCE_POLICY_ROUTE = '/inference-policy';
export type InferencePolicy = {
  systemPrompt: string;
  suppressHan: boolean;
  hanBias: number;
  modelBias: Record<string, Record<string, number>>;
  temperature: number | null;
  reasoning: boolean | null;
};

export const defaultInferencePolicy: InferencePolicy = {
  systemPrompt: '', suppressHan: true, hanBias: -80, modelBias: {}, temperature: null, reasoning: null,
};

export function validTokenBias(value: unknown): value is Record<string, number> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([id, bias]) => /^(0|[1-9][0-9]{0,9})$/.test(id) &&
      typeof bias === 'number' && Number.isFinite(bias) && bias >= -100 && bias <= 100);
}

export function parseInferencePolicy(value: unknown): InferencePolicy | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { systemPrompt, suppressHan, hanBias, modelBias, temperature, reasoning } = value as InferencePolicy;
  if (typeof systemPrompt !== 'string' || systemPrompt.length > 32768 || systemPrompt.includes('\0') ||
      typeof suppressHan !== 'boolean' || !Number.isFinite(hanBias) || hanBias < -100 || hanBias >= 0 ||
      (temperature !== null && !isTemperature(temperature)) || (reasoning !== null && typeof reasoning !== 'boolean') ||
      !modelBias || typeof modelBias !== 'object' || Array.isArray(modelBias) ||
      !Object.entries(modelBias).every(([name, ids]) => name.trim() === name && name.length > 0 && name.length <= 300 &&
        !name.includes('\0') && validTokenBias(ids))) return null;
  return { systemPrompt: systemPrompt.trim() ? systemPrompt : '', suppressHan, hanBias, modelBias, temperature, reasoning };
}
