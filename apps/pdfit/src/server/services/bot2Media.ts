import { sendInference } from '@pdfit/pdfit/server';
import { AI_MODEL_PRIORITY } from '@pdfit/pdfit/server';
import { DEFAULT_TTS_VOICE } from '@pdfit/pdfit/common/protocol/ai-model';
import type { PostgresSettingsStore } from './settingsStore.js';

const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

export function createBot2Media(settings: Pick<PostgresSettingsStore, 'resolveMedia'>, request: typeof fetch) {
  return {
    async generateImage(prompt: string, signal: AbortSignal) {
      const endpoint = await settings.resolveMedia('image');
      if (!endpoint) throw new Error('No configured default image model');
      const url = new URL(endpoint.server.url);
      url.pathname = url.pathname.replace(/\/$/, '') + '/images/generations';
      const headers = new Headers(endpoint.headers);
      headers.set('Content-Type', 'application/json');
      headers.set('Accept', 'application/json');
      return endpoint.requestQueue.run({ signal, timeoutMs: endpoint.timeoutMs, priority: AI_MODEL_PRIORITY.interactive }, async active => {
        const response = await sendInference(request, url, { kind: 'image' }, {
          method: 'POST', headers, signal: active, redirect: 'error',
          body: { model: endpoint.model.name, prompt, size: '1024x1024', quality: endpoint.model.quality ?? 'auto', n: 1, output_format: 'png', response_format: 'b64_json' },
        });
        if (!response.ok) throw new Error(`Image generation failed (${response.status})`);
        const result: unknown = await response.json();
        const data = result && typeof result === 'object' && 'data' in result && Array.isArray(result.data) ? result.data[0] : undefined;
        const base64 = data && typeof data.b64_json === 'string' ? data.b64_json : undefined;
        if (!base64 || base64.length > Math.ceil(MAX_MEDIA_BYTES / 3) * 4) throw new Error('Image provider did not return a usable image');
        const bytes = Buffer.from(base64, 'base64');
        const mimeType = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
          : bytes[0] === 255 && bytes[1] === 216 ? 'image/jpeg' : null;
        if (!mimeType || bytes.length > MAX_MEDIA_BYTES) throw new Error('Unsupported generated image');
        return { bytes, mimeType };
      });
    },
    async synthesizeAudio(text: string, signal: AbortSignal) {
      const endpoint = await settings.resolveMedia('tts');
      if (!endpoint) throw new Error('No configured default speech model');
      const url = new URL(endpoint.server.url);
      url.pathname = url.pathname.replace(/\/$/, '') + '/audio/speech';
      const headers = new Headers(endpoint.headers);
      headers.set('Content-Type', 'application/json');
      headers.set('Accept', 'audio/mpeg');
      return endpoint.requestQueue.run({ signal, timeoutMs: endpoint.timeoutMs, priority: AI_MODEL_PRIORITY.interactive }, async active => {
        const response = await sendInference(request, url, { kind: 'speech' }, {
          method: 'POST', headers, signal: active, redirect: 'error',
          body: { model: endpoint.model.name, voice: endpoint.model.voice || DEFAULT_TTS_VOICE, input: text, response_format: 'mp3' },
        });
        if (!response.ok || !response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'audio/mpeg') {
          await response.body?.cancel();
          throw new Error(`Speech synthesis failed (${response.status})`);
        }
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_MEDIA_BYTES) throw new Error('Generated audio is too large');
            chunks.push(value);
          }
        } finally { await reader.cancel().catch(() => undefined); }
        if (!size) throw new Error('Speech provider returned empty audio');
        return { bytes: Buffer.concat(chunks), mimeType: 'audio/mpeg' };
      });
    },
  };
}
