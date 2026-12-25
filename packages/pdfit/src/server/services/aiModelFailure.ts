import { clearTimeout, setTimeout } from 'node:timers';

type FailureKind = 'model-unavailable' | 'transient-transport' | 'request-invalid' | 'upstream-error' | 'output-limit';

interface FailureDetails {
  httpStatus?: number;
  code?: string;
  backend?: string;
  cause?: unknown;
  providerDetail?: string;
}

export class AiModelRequestError extends Error {
  readonly httpStatus?: number;
  readonly code?: string;
  readonly backend?: string;
  /** The provider's own reason for a 402 or 429. Other statuses may echo credentials or request text. */
  readonly providerDetail?: string;

  constructor(readonly failureKind: FailureKind, message: string, details: FailureDetails = {}) {
    super(message, { cause: details.cause });
    this.name = 'AiModelRequestError';
    this.httpStatus = details.httpStatus;
    this.code = details.code;
    this.backend = details.backend;
    this.providerDetail = details.providerDetail;
  }
}

const NETWORK_CODES = new Set([
  'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'EPIPE', 'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);
const TEMPORARY_HTTP = new Set([408, 429, 502, 503, 504]);
const VALIDATION_CODES = new Set([
  'invalid_request_error', 'invalid_image', 'invalid_image_format', 'unsupported_image_format',
  'context_length_exceeded', 'invalid_parameter',
]);
const ERROR_PREFIX_LIMIT = 8 * 1024;
const ERROR_READ_TIMEOUT_MS = 1_000;
const QUOTA_HTTP = new Set([402, 429]);
const PROVIDER_DETAIL_LIMIT = 240;

export function safeModelBackend(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(value) ? value : undefined;
}

function providerMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return '';
}

function modelUnavailable(message: string): boolean {
  return /\bno (?:matching loaded model|models? (?:are |is )?loaded)\b/i.test(message);
}

function requestInvalid(error: unknown, message: string): boolean {
  if (error && typeof error === 'object') {
    if ('code' in error && typeof error.code === 'string' && VALIDATION_CODES.has(error.code)) return true;
    if ('type' in error && typeof error.type === 'string' && VALIDATION_CODES.has(error.type)) return true;
  }
  return /\b(?:(?:bad|invalid|unsupported) (?:image|input|message|content|parameter)|context length exceeded)\b/i.test(message);
}

async function readErrorPrefix(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let remaining = ERROR_PREFIX_LIMIT;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ERROR_READ_TIMEOUT_MS);
  });
  let prefix = '';
  try {
    while (remaining > 0) {
      const chunk = await Promise.race([reader.read(), timedOut]);
      if (!chunk || chunk.done) break;
      const bytes = chunk.value.subarray(0, remaining);
      prefix += decoder.decode(bytes, { stream: true });
      remaining -= bytes.length;
    }
    return prefix + decoder.decode();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function quotaDetail(response: Response): Promise<string | undefined> {
  try {
    // Only a JSON error message is repeated; a gateway's HTML page is not.
    const body = JSON.parse(await readErrorPrefix(response));
    return providerMessage(body?.error ?? body).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, PROVIDER_DETAIL_LIMIT) || undefined;
  } catch {
    return undefined;
  }
}

export async function modelHttpFailure(response: Response, backend?: string): Promise<AiModelRequestError> {
  const { status: httpStatus } = response;
  const message = `AI model request failed (${httpStatus}).`;
  const details = { httpStatus, backend, providerDetail: QUOTA_HTTP.has(httpStatus) ? await quotaDetail(response) : undefined };
  if (httpStatus === 400) {
    const prefix = await readErrorPrefix(response);
    let error: unknown;
    try {
      const body = JSON.parse(prefix);
      error = body?.error ?? body;
    } catch {
      error = prefix;
    }
    const text = providerMessage(error);
    if (/stream_options|include_usage/i.test(text) && /not supported|unsupported|unknown|unrecognized|unexpected|not allowed|extra (?:field|input)/i.test(text)) {
      return new AiModelRequestError('request-invalid', message, { ...details, code: 'STREAM_USAGE_UNSUPPORTED' });
    }
    if (modelUnavailable(text)) {
      return new AiModelRequestError('model-unavailable', message, { ...details, code: 'MODEL_UNAVAILABLE' });
    }
    if (requestInvalid(error, text)) {
      return new AiModelRequestError('request-invalid', message, { ...details, code: 'REQUEST_INVALID' });
    }
  } else if (!QUOTA_HTTP.has(httpStatus)) {
    void response.body?.cancel().catch(() => undefined);
  }
  const kind = TEMPORARY_HTTP.has(httpStatus) ? 'transient-transport' : 'upstream-error';
  return new AiModelRequestError(kind, message, { ...details, code: 'UPSTREAM_HTTP' });
}

export function modelStreamFailure(error: unknown, httpStatus: number, backend?: string): AiModelRequestError {
  const message = 'AI model returned a stream error';
  const details = { backend, httpStatus };
  const providerError = providerMessage(error);
  if (modelUnavailable(providerError)) {
    return new AiModelRequestError('model-unavailable', message, { ...details, code: 'MODEL_UNAVAILABLE' });
  }
  if (/\b(?:LM Link connection closed|predict (?:request )?failed: fetch failed|upstream transport failed)\b/i.test(providerError)) {
    return new AiModelRequestError('transient-transport', message, { ...details, code: 'STREAM_INTERRUPTED' });
  }
  return new AiModelRequestError('upstream-error', message, { ...details, code: 'UPSTREAM_STREAM' });
}

export function modelTransportFailure(error: unknown, httpStatus?: number, backend?: string): AiModelRequestError | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && NETWORK_CODES.has(code)) {
    return new AiModelRequestError('transient-transport', 'AI model connection failed.', { backend, httpStatus, code, cause });
  }
}
