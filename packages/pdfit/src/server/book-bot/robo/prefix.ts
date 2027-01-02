import type { BookBotModelConfig } from '../types.js';

// Only reuse a relay returned by this model during this generation. A configured
// session belongs to the caller and must never be overwritten.
export function roboRelay(model: BookBotModelConfig) {
  const headers = { ...model.headers };
  const fixed = Object.keys(headers).some(name => /^(x-apibond-session-id|x-session-id)$/i.test(name));
  return {
    headers,
    onRelaySession(value: string) {
      if (!fixed) headers['x-apibond-session-id'] = value;
    },
  };
}
