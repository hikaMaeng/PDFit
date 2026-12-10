import { createHash, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { RequestHandler } from 'express';
import { aiModelTimeoutMs } from '@pdfit/pdfit/common/protocol/ai-model';
import { AI_MODEL_PRIORITY } from '@pdfit/pdfit/server';
import type { PostgresSettingsStore } from './settingsStore.js';

const sizes = new Set(['1024x1024', '1536x1024', '1024x1536']);
const qualities = new Set(['auto', 'low', 'medium', 'high']);
const maxReferenceLength = Math.ceil(4 * 1024 * 1024 / 3) * 4;
const hash = (value: string) => createHash('sha256').update(value).digest();

// apps/pdfit/docs/api.md#기본-ai-모델
export function createComicAiImageHandler(settings: Pick<PostgresSettingsStore, 'resolveMedia'>,
  token: string | undefined, request: typeof fetch): RequestHandler {
  const tokenHash = token ? hash('Bearer ' + token) : null;
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!tokenHash || !timingSafeEqual(tokenHash, hash(req.get('authorization') ?? ''))) {
      res.sendStatus(401);
      return;
    }
    const { prompt, size, quality, references } = req.body ?? {};
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 64_000 ||
        !sizes.has(size) || !qualities.has(quality) || !Array.isArray(references) || references.length > 20 ||
        references.some((value) => typeof value !== 'string' || !value.length || value.length > maxReferenceLength)) {
      res.sendStatus(400);
      return;
    }
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once('close', onClose);
    try {
      const endpoint = await settings.resolveMedia('image');
      if (!endpoint) {
        res.status(503).json({ error: 'Select a default image generation model in PDFit AI settings.' });
        return;
      }
      const { server, model, requestQueue } = endpoint;
      const url = new URL(server.url);
      const route = references.length ? 'edits' : 'generations';
      url.pathname = url.pathname.replace(/\/$/, '') + '/images/' + route;
      const headers = new Headers(endpoint.headers);
      headers.set('Accept', 'application/json');
      headers.delete('Content-Type');
      headers.delete('Content-Length');
      let body: string | FormData;
      if (route === 'edits') {
        body = new FormData();
        for (const [key, value] of Object.entries({ model: model.name, prompt, size, quality, output_format: 'png', n: '1' })) {
          body.set(key, value);
        }
        for (const [index, reference] of references.entries()) {
          const bytes = Uint8Array.from(Buffer.from(reference, 'base64'));
          body.append('image[]', new Blob([bytes], { type: 'image/png' }), `reference-${index}.png`);
        }
      } else {
        headers.set('Content-Type', 'application/json');
        body = JSON.stringify({ model: model.name, prompt, size, quality, output_format: 'png', n: 1 });
      }
      await requestQueue.run({ signal: abort.signal, priority: AI_MODEL_PRIORITY.interactive,
        timeoutMs: aiModelTimeoutMs(server.requestTimeoutMinutes) }, async (signal) => {
        const response = await request(url, { method: 'POST', headers, body, redirect: 'error', signal });
        console.info('[comicai-image]', JSON.stringify({ serverId: server.id, model: model.name, route, status: response.status }));
        res.status(response.status).type('application/json');
        if (!response.body) res.end();
        else await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), res, { signal });
      });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) next(error);
      else res.status(502).json({ error: 'The PDFit image model endpoint could not be reached.' });
    } finally { res.off('close', onClose); }
  };
}
