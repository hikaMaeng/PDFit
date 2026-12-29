import { createHash, randomUUID } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Leave ordinary endpoints and relay-issued sessions alone. A configured relay pin
// must never pin all viewer conversations to one shared session.
export function viewerModelHeaders(configured: Record<string, string>, sessionId: string, endpointKey: string) {
  const headers = { ...configured };
  const pin = Object.keys(headers).find(key => /^x-apibond-session-id$/i.test(key))
    ?? Object.keys(headers).find(key => /^x-session-id$/i.test(key));
  if (pin) {
    const scoped = 'pdfit-viewer-' + digest(JSON.stringify([sessionId, endpointKey, headers[pin]]));
    for (const name of Object.keys(headers)) if (/^(x-apibond-session-id|x-session-id)$/i.test(name)) headers[name] = scoped;
  }
  for (const name of Object.keys(headers)) if (/^x-request-id$/i.test(name)) headers[name] = randomUUID();
  return headers;
}

export function relayReference(headers: Record<string, string>, issued?: string) {
  const pin = Object.entries(headers).find(([key]) => /^(x-apibond-session-id|x-session-id)$/i.test(key));
  const value = issued ?? pin?.[1];
  return value ? digest(value).slice(0, 12) : undefined;
}
