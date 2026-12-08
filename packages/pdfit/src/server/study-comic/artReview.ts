import { inspectComicArt, type ArtCandidate, type ArtReview } from '@comicai/core/review';
import type { ComicPanel, ComicStoryboard } from '../../common/protocol/study-comic/index.js';
import type { VisionOcrServer } from '../ocr/visionOcr.js';
import { ComicFailure } from './source.js';
import { comicVisionModel } from './vision.js';
export type { ArtCandidate, ArtReview } from '@comicai/core/review';

export function reviewComicArt(request: typeof fetch, vision: VisionOcrServer, panel: ComicPanel,
  image: Buffer, signal: AbortSignal, characters: ComicStoryboard['characters'] = []): Promise<ArtReview> {
  return inspectComicArt(comicVisionModel(request, vision), panel, image, signal, characters);
}

// Checkpoint the received pixels before inspecting them so a retry after a vision outage
// can review the same drawing. A single attempt spends at most one corrective image call.
export async function selectComicArt(candidate: ArtCandidate | null, draw: (correction?: string) => Promise<Buffer>,
  inspect: (image: Buffer) => Promise<ArtReview>, save: (candidate: ArtCandidate) => Promise<void>, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    if (!candidate) {
      candidate = { image: await draw(), round: 1 };
      signal.throwIfAborted();
      await save(candidate);
    }
    const review = candidate.review ?? await inspect(candidate.image);
    if (!candidate.review) {
      candidate = { ...candidate, review };
      signal.throwIfAborted();
      await save(candidate);
    }
    if (review.action === 'visible' && review.prop !== 'missing') return candidate.image;
    if (candidate.round === 2) throw new ComicFailure('image');
    candidate = { image: await draw(review.correction), round: 2 };
    signal.throwIfAborted();
    await save(candidate);
  }
}
