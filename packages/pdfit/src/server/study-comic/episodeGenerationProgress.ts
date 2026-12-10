import type {
  EpisodeDraftPhase, EpisodeGeneration, EpisodeGenerationIssue, EpisodeGenerationProgress,
} from '../../common/protocol/study-comic/education.js';
import type { ComicAiJob } from './comicAiClient.js';

const phases: ReadonlySet<unknown> = new Set<EpisodeDraftPhase>(['preparing', 'assigning', 'generating', 'validating']);

const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function issueCode(code: unknown): EpisodeGenerationIssue | undefined {
  switch (code) {
    case 'provider_error':
    case 'provider': return 'provider';
    case 'invalid_draft':
    case 'script': return 'invalidDraft';
    case 'invalid_input': return 'invalidInput';
    case 'storage': return 'comicAiStorage';
  }
}

export function episodeGenerationProgress(job: ComicAiJob, stored: EpisodeGeneration) {
  const remote = job.episodeProgress as {
    phase?: EpisodeDraftPhase; requested?: unknown; completed?: unknown; active?: unknown;
    issue?: { code?: unknown; index?: unknown };
  } | null | undefined;
  const requested = Number(stored.requested);
  let progress: EpisodeGenerationProgress | null | undefined = stored.progress;
  const hasProgress = remote && remote.phase && phases.has(remote.phase) && remote.requested === requested &&
    within(remote.completed, 0, requested);
  if (hasProgress && remote.phase && typeof remote.completed === 'number') {
    const indexes = new Set<number>();
    const active: NonNullable<EpisodeGenerationProgress['active']> = [];
    if (Array.isArray(remote.active)) {
      for (const entry of remote.active) {
        const { index, status } = entry ?? {};
        if (!within(index, 1, requested) || indexes.has(index) || (status !== 'generating' && status !== 'validating')) continue;
        indexes.add(index);
        active.push({ index, status });
      }
    }
    progress = { phase: remote.phase, completed: remote.completed, active: active.sort((a, b) => a.index - b.index) };
  } else if (job.status === 'running' && job.stage === 'episode_ideas' && (!progress || progress.phase === 'preparing')) {
    progress = { phase: 'generating' };
  }
  const reported = hasProgress ? issueCode(remote.issue?.code) : undefined;
  const terminal = job.status === 'failed' ? issueCode(job.error?.code) : undefined;
  const code = terminal ?? reported;
  const index = reported === code && within(remote?.issue?.index, 1, requested) ? remote.issue.index : undefined;
  const issue = code ? { code, ...(index !== undefined && { index }) } : null;
  return { progress, issue };
}
