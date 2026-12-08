import { generateComicStage as runStage, type StageArtifacts } from '@comicai/core/pipeline';
import { ComicFailure, type ComicLlmStage, type ComicSection, type EducationSettings, type ComicSourceContext } from '@comicai/core/story';
import type { BookBotModelConfig } from '../book-bot/types.js';
import { comicJsonModel } from './generate.js';
import { comicPoses } from './posePrompt.js';

export { validateComicStage, type StageArtifacts } from '@comicai/core/pipeline';

export function displayArtifacts(artifacts: StageArtifacts): StageArtifacts {
  const visible = { ...artifacts };
  if (visible.summary) visible.summary = (visible.summary as { value: unknown }).value;
  // Evidence points into this exact draft. Editing a scene invalidates those references.
  if (visible.scenario) {
    if (typeof visible.scenario !== 'object' || Array.isArray(visible.scenario)) throw new ComicFailure('script');
    visible.scenario = { scenes: (visible.scenario as { scenes: unknown }).scenes };
  }
  return visible;
}

export async function generateComicStage(request: typeof fetch, model: BookBotModelConfig, stage: ComicLlmStage,
  section: ComicSection, language: string, settings: EducationSettings, previous: StageArtifacts, context?: ComicSourceContext) {
  return runStage(comicJsonModel(request, model), stage, section, language, settings, previous, context, stage === 'storyboard' ? await comicPoses() : []);
}
