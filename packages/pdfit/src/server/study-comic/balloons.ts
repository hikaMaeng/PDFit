import { locateComicLettering, type LetteredArt } from '@comicai/core/lettering';
import type { ComicPanel, ComicStoryboard } from '../../common/protocol/study-comic/index.js';
import type { VisionOcrServer } from '../ocr/visionOcr.js';
import { comicVisionModel } from './vision.js';
export { clearBalloonInk, type LetteredArt } from '@comicai/core/lettering';

export function prepareComicLettering(request: typeof fetch, endpoint: VisionOcrServer, image: Buffer, panel: ComicPanel,
  characters: ComicStoryboard['characters'], signal: AbortSignal): Promise<LetteredArt> {
  return locateComicLettering(comicVisionModel(request, endpoint), image, panel, characters, signal);
}
