import type { ComicVisionModel } from '@comicai/core/model';
import type { VisionOcrServer } from '../ocr/visionOcr.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../services/aiModelRequest.js';

export function comicVisionModel(request: typeof fetch, config: VisionOcrServer): ComicVisionModel<VisionOcrServer> {
  return {
    config,
    inspect: (endpoint, instruction, input, image, signal, reasoning) => streamAiCompletion(chatCompletionsUrl(endpoint.baseUrl), {
      model: endpoint.model, temperature: 0, ...(reasoning ? { reasoning_effort: reasoning } : {}),
      messages: [{ role: 'system', content: instruction }, { role: 'user', content: [
        ...(input ? [{ type: 'text', text: JSON.stringify(input) }] : []),
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(image).toString('base64') } },
      ] }],
    }, { request, signal, headers: endpoint.headers, timeoutMs: endpoint.timeoutMs, concurrency: endpoint.ocrConcurrency,
      priority: AI_MODEL_PRIORITY.interactive }),
  };
}
