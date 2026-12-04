type RuleType = 'integer' | 'number' | 'string' | 'boolean' | 'object' | 'array' | 'null';

export type ToolRule = {
  type?: RuleType | readonly RuleType[];
  enum?: readonly (string | boolean)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  items?: ToolRule;
  pattern?: string;
  description?: string;
  properties?: Record<string, ToolRule>;
  required?: readonly string[];
  additionalProperties?: false;
  anyOf?: readonly ToolRule[];
};

export const toolObject = (properties: Record<string, ToolRule> = {}, required: readonly string[] = []) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false as const });

export type ToolParameters = ReturnType<typeof toolObject> & Pick<ToolRule, 'anyOf'>;

export function modelTool(name: string, description: string, parameters: ToolParameters = toolObject()) {
  return { type: 'function' as const, function: { name, description, parameters } };
}

function actionBranch(action: string, parameters: ToolRule): ToolRule {
  return {
    ...toolObject({ action: { type: 'string', enum: [action] }, ...parameters.properties }, ['action', ...(parameters.required ?? [])]),
    ...(parameters.anyOf && { anyOf: parameters.anyOf.map(branch => actionBranch(action, branch)) }),
  };
}

export function groupedModelTool(name: string, actions: readonly { action: string; description: string; parameters: ToolParameters }[]) {
  const properties: Record<string, ToolRule> = { action: { type: 'string', enum: [...new Set(actions.map(entry => entry.action))] } };
  for (const { parameters } of actions) {
    for (const [key, rule] of Object.entries(parameters.properties)) {
      const existing = properties[key];
      properties[key] = !existing || JSON.stringify(existing) === JSON.stringify(rule) ? rule : {};
    }
  }
  return modelTool(name, actions.map(({ action, description }) => action + ': ' + description).join('\n'), {
    ...toolObject(properties, ['action']),
    anyOf: actions.map(({ action, parameters }) => actionBranch(action, parameters)),
  });
}

export function matchesToolRule(rule: ToolRule, value: unknown): boolean {
  if (rule.anyOf && !rule.anyOf.some(candidate => matchesToolRule(candidate, value))) return false;
  if (rule.enum && !rule.enum.some(candidate => candidate === value)) return false;
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const types = typeof rule.type === 'string' ? [rule.type] : rule.type;
  if (types && !types.some(expected => expected === type || expected === 'integer' && Number.isSafeInteger(value))) return false;
  if (typeof value === 'string') {
    return !value.includes('\0') && value.length >= (rule.minLength ?? 0) && value.length <= (rule.maxLength ?? Infinity) &&
      (!rule.pattern || new RegExp(rule.pattern, 'u').test(value));
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
  }
  if (Array.isArray(value)) {
    return value.length >= (rule.minItems ?? 0) && value.length <= (rule.maxItems ?? Infinity) &&
      (!rule.uniqueItems || new Set(value).size === value.length) && (!rule.items || value.every(entry => matchesToolRule(rule.items!, entry)));
  }
  if (value && typeof value === 'object') {
    const properties = rule.properties ?? {};
    return (rule.required ?? []).every(key => Object.prototype.hasOwnProperty.call(value, key)) && Object.entries(value).every(([key, entry]) =>
      Object.prototype.hasOwnProperty.call(properties, key) ? matchesToolRule(properties[key], entry) : rule.additionalProperties !== false);
  }
  return true;
}
