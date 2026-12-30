import { sendInference } from '@pdfit/pdfit/server';
import type { AccountSettingsGrant } from '../accounts/settings.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { RequestHandler } from 'express';
import { AI_MODEL_PRIORITY } from '@pdfit/pdfit/server';
import type { PostgresSettingsStore } from './settingsStore.js';

const sizes = new Set(['1024x1024', '1536x1024', '1024x1536']);
const qualities = new Set(['auto', 'low', 'medium', 'high']);
const maxReferenceLength = Math.ceil(4 * 1024 * 1024 / 3) * 4;
const seededImageModel = 'unsloth-flux2-klein-9b';

// apps/pdfit/docs/api.md#기본-ai-모델
export function createComicAiImageHandler(settings: Pick<PostgresSettingsStore, 'resolveMedia'>,
  request: typeof fetch, options: { importedImage?: AccountSettingsGrant['image']; modelOverride?: string; textOnlyModels?: ReadonlySet<string>; negativePrompt?: string } = {}): RequestHandler {
  return async (req, res, next) => {
    const { prompt, size, quality: requestedQuality, references, seed } = req.body ?? {};
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 64_000 ||
        !sizes.has(size) || !qualities.has(requestedQuality) || !Array.isArray(references) || references.length > 20 ||
        (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff)) ||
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
      const { server, requestQueue, timeoutMs } = endpoint;
      const selection = req.body.selection;
      if (selection !== undefined && (selection?.serverId !== server.id || selection.modelId !== endpoint.model.id
        || selection.connectionVersion !== server.connectionVersion || selection.model !== endpoint.model.name)) {
        res.status(409).json({ error: 'PDFit image settings changed. Retry with the current model.' });
        return;
      }
      const imported = options.importedImage;
      const initialOverride = imported && imported.serverId === server.id && imported.modelId === endpoint.model.id
        && imported.name === endpoint.model.name ? imported.override : undefined;
      const editor = references.length
        ? server.mediaCandidates?.find(item => item.role === 'imageEdit' && item.useForEdits) : undefined;
      const selected = editor ?? endpoint.model;
      const model = editor?.name || initialOverride || options.modelOverride || selected.name;
      const quality = selected.quality ?? requestedQuality;
      const url = new URL(server.url);
      const textOnly = options.textOnlyModels?.has(model) === true;
      const omitReferences = references.length > 0 && textOnly;
      const route = references.length && !textOnly ? 'edits' : 'generations';
      url.pathname = url.pathname.replace(/\/$/, '') + '/images/' + route;
      const headers = new Headers(endpoint.headers);
      headers.set('Accept', 'application/json');
      headers.delete('Content-Type');
      headers.delete('Content-Length');
      let body: object;
      if (route === 'edits') {
        const form = new FormData();
        body = form;
        for (const [key, value] of Object.entries({ model, prompt, size, quality, output_format: 'png', n: '1' })) {
          form.set(key, value);
        }
        for (const [index, reference] of references.entries()) {
          const bytes = Uint8Array.from(Buffer.from(reference, 'base64'));
          form.append('image[]', new Blob([bytes], { type: 'image/png' }), `reference-${index}.png`);
        }
      } else {
        headers.set('Content-Type', 'application/json');
        body = {
          model,
          prompt: omitReferences ? prompt + ' No reference images are attached. Use the written cast and costume descriptions.' : prompt,
          size, quality, output_format: 'png', n: 1,
          ...(model === seededImageModel && seed !== undefined && { seed }),
          ...(textOnly && { response_format: 'b64_json' }),
          ...(textOnly && options.negativePrompt && { negative_prompt: options.negativePrompt }),
        };
      }
      await requestQueue.run({ signal: abort.signal, priority: AI_MODEL_PRIORITY.interactive, timeoutMs }, async (signal) => {
        const response = await sendInference(request, url, { kind: 'image' }, { method: 'POST', headers, body, redirect: 'error', signal });
        console.info('[comicai-image]', JSON.stringify({ serverId: server.id, model, route,
          omittedReferences: omitReferences ? references.length : 0, status: response.status }));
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
