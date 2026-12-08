import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  COMIC_LLM_STAGES, MAX_COMIC_PANELS, parseComicBalloonRects, parseComicStoryboard, STUDY_ID,
  type ComicBook, type ComicError, type ComicJob, type ComicLlmStage, type ComicPipeline,
  type ComicSection, type ComicStoryboard, type ComicTask, type ComicTaskStage, type EducationSettings,
} from '../../common/protocol/study-comic/index.js';
import { ComicFailure, type ComicSourceContext } from './source.js';
import type { StudyEducationStore } from './educationStore.js';
import type { StudyComicStore } from './store.js';
import type { ComicAiLink } from './comicAiLinks.js';
import { comicAiClient, type ComicAiJob, type ComicAiStage, type ComicAiRetry } from './comicAiClient.js';

type JobInput = {
  section: ComicSection;
  language: string;
  settings: EducationSettings;
  context?: ComicSourceContext;
  previous?: Partial<Record<ComicAiStage, unknown>>;
};

const idempotencyKey = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const imageStages = new Set(['art', 'review', 'lettering']);

function panelCount(job: ComicAiJob) {
  const panels = (job.artifacts.storyboard as { panels?: unknown[] } | undefined)?.panels;
  return Array.isArray(panels) ? Math.min(panels.length, MAX_COMIC_PANELS) : 0;
}

function errorCode(job: ComicAiJob): ComicError | null {
  if (job.status !== 'failed') return null;
  return imageStages.has(job.stage ?? '') ? 'image' : 'script';
}

export function projectComicAiJob(link: ComicAiLink, job: ComicAiJob): ComicJob {
  const phase = job.status === 'succeeded' ? 'done' : job.status === 'failed' || job.status === 'cancelled' ? job.status
    : imageStages.has(job.stage ?? '') || job.artifacts.storyboard ? 'images' : 'script';
  return {
    id: link.id, bookTitle: link.filename, section: link.section, phase, running: job.status === 'running',
    scriptSkipped: Boolean(job.artifacts.storyboard && !job.artifacts.summary), done: phase === 'done' ? panelCount(job) : 0, total: panelCount(job),
    error: errorCode(job), resumable: job.status === 'failed' || job.status === 'cancelled',
    hasCheckpoints: Object.keys(job.artifacts).length > 0,
  };
}

export function parseComicAiTask(id: string) {
  const [jobId, stage, number, extra] = id.split(':');
  if (extra !== undefined || !STUDY_ID.test(jobId) || !/^[0-6]$/.test(number ?? '')) return null;
  const page = Number(number);
  if (page === 0 ? !COMIC_LLM_STAGES.includes(stage as ComicLlmStage) : stage !== 'image' && stage !== 'lettering') return null;
  return { jobId, stage: stage as ComicTaskStage, page };
}

function hasPanel(artifact: unknown, page: number): boolean {
  const rows = (artifact as { panels?: Array<{ panel: number }> } | undefined)?.panels;
  return Array.isArray(rows) && rows.some(row => row?.panel === page);
}

export function projectComicAiTasks(link: ComicAiLink, job: ComicAiJob): ComicTask[] {
  const stages: Array<{ stage: ComicTaskStage; page: number; complete: boolean }> =
    COMIC_LLM_STAGES.map(stage => ({ stage, page: 0, complete: job.artifacts[stage] !== undefined }));
  for (let page = 1; page <= panelCount(job); page++) {
    stages.push({ stage: 'image', page, complete: hasPanel(job.artifacts.art, page) || hasPanel(job.artifacts.review, page) });
    stages.push({ stage: 'lettering', page, complete: hasPanel(job.artifacts.lettering, page) });
  }
  const activeStage = job.stage === 'art' || job.stage === 'review' ? 'image' : job.stage;
  const target = stages.findIndex(row => !row.complete && (activeStage ? row.stage === activeStage : !job.artifacts.storyboard || row.page > 0));
  return stages.map(({ stage, page, complete }, index) => ({
    stage, page, id: link.id + ':' + stage + ':' + page, jobId: link.id, bookTitle: link.filename, section: link.section,
    status: complete ? 'done' : index !== target || job.status === 'succeeded' ? 'pending' : job.status,
    error: index === target ? errorCode(job) : null,
    canRetry: index === target && (job.status === 'failed' || job.status === 'cancelled'),
  }));
}

function visibleArtifacts(job: ComicAiJob): ComicPipeline['artifacts'] {
  const { summary, objectives, scenario, visuals, storyboard } = job.artifacts;
  return {
    summary: (summary as { value?: unknown } | undefined)?.value, objectives,
    scenario: scenario && { scenes: (scenario as { scenes?: unknown }).scenes }, visuals, storyboard,
  };
}

function storyboardResult(link: ComicAiLink, job: ComicAiJob): ComicStoryboard | null {
  const story = job.artifacts.storyboard as Partial<ComicStoryboard> | undefined;
  if (!Array.isArray(story?.characters) || !story.characters.every(character =>
    character && typeof character.id === 'string' && typeof character.name === 'string' &&
    typeof character.persona === 'string' && typeof character.appearance === 'string') || typeof story.background !== 'string') return null;
  const parsed = parseComicStoryboard(story, link.section, story.characters, true);
  return parsed?.panels.length ? { ...parsed, characters: story.characters, background: story.background } : null;
}

function withLettering(story: ComicStoryboard, job: ComicAiJob): ComicStoryboard {
  const panels = (job.artifacts.lettering as { panels?: Array<{ panel: number; balloons: unknown; composed: boolean }> } | undefined)?.panels;
  if (!Array.isArray(panels)) return story;
  return { ...story, panels: story.panels.map((panel, index) => {
    const entry = panels.find(row => row?.panel === index + 1);
    const balloons = entry && parseComicBalloonRects(entry.balloons, panel.dialogue.length);
    return balloons ? { ...panel, balloons, composedLettering: entry.composed === true } : panel;
  }) };
}

export function createComicAiJobs(store: StudyComicStore, education: StudyEducationStore,
  token: string | undefined, request?: typeof fetch) {
  const links = store.comicAiLinks;
  const client = (url: string) => comicAiClient(url, token, request);
  const requireUrl = async () => {
    const url = await education.comicAiUrl();
    if (!url) throw new ComicFailure('comicai');
    return url;
  };

  async function show(link: ComicAiLink, url: string) {
    if (link.url !== url) throw new ComicFailure('comicaiConnection');
    return client(url).job(link.id);
  }

  async function references(input: JobInput) {
    const cast = (input.previous?.storyboard as ComicStoryboard | undefined)?.characters;
    return (await Promise.all(input.settings.characters.filter(profile => profile.photos.length &&
      (!cast || cast.some(character => character.profileId === profile.id))).slice(0, 20).map(async profile => {
      for (const id of profile.photos) {
        const photo = await education.photo(profile.id, id);
        if (photo) {
          const png = await sharp(photo, { limitInputPixels: 4_194_304 }).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
          return { profileId: profile.id, image: png.toString('base64') };
        }
      }
      return null;
    }))).filter(Boolean);
  }

  async function submit(book: ComicBook, url: string, input: JobInput, revision: string | null,
    sourceHash: string, from?: ComicAiStage) {
    const photos = await references(input);
    return store.jobs.guard(book, async connection => {
      const prior = await links.latest(book, connection);
      if (prior?.url === url) {
        const status = await show(prior, url);
        if (status.status === 'queued' || status.status === 'running') throw new ComicFailure('busy');
      }
      const remote = client(url);
      const body = { kind: 'episode', input, through: 'lettering', from, references: photos, lettering: 'compose' };
      const key = idempotencyKey([book.folder, book.filename, book.key, revision, sourceHash, prior?.id, body]);
      const id = await remote.start(body, key);
      const link = await links.add({ ...book, id, section: input.section, url, language: input.language, revision, source: sourceHash }, connection);
      return projectComicAiJob(link, { id, status: 'queued', stage: from ?? 'summary', artifacts: input.previous ?? {}, error: null });
    });
  }

  async function target(id: string, url: string) {
    const link = await links.byId(id);
    if (!link || link.url !== url) return null;
    return link;
  }

  async function republish(link: ComicAiLink, job: ComicAiJob) {
    if (job.status !== 'succeeded' || link.imported) return;
    const story = storyboardResult(link, job);
    if (!story) throw new ComicFailure('script');
    const published = withLettering(story, job);
    const images = await Promise.all(published.panels.map((_, index) => client(link.url).png(link.id, index + 1)));
    await store.jobs.guard(link, async connection => {
      const current = await links.latest(link, connection);
      if (current?.id !== link.id || current.imported) return;
      await store.save(link, link.revision, link.source, story, { storyboard: published, images }, connection);
      await links.imported(link.id, connection);
    });
  }

  async function restart(link: ComicAiLink, url: string, retry: ComicAiRetry) {
    const current = await store.get(link);
    return store.jobs.guard(link, async connection => {
      if ((await links.latest(link, connection))?.id !== link.id) throw new ComicFailure('changed');
      const id = await client(url).retry(link.id, retry, idempotencyKey([link.id, retry]));
      const next = await links.add({ ...link, id, revision: current?.revision ?? null }, connection);
      return projectComicAiJob(next, { id, status: 'queued', stage: retry.from ?? null, artifacts: retry.previous ?? {}, error: null });
    });
  }

  const retry = (link: ComicAiLink, url: string, stage?: ComicTaskStage, page?: number) =>
    restart(link, url, { from: stage === 'image' ? 'art' : stage, panel: page || undefined });

  return {
    requireUrl, submit, target, retry,
    async latest(book: ComicBook) {
      const [url, link] = await Promise.all([education.comicAiUrl(), links.latest(book)]);
      if (!url || link?.url !== url) return null;
      try {
        const job = await show(link, url);
        await republish(link, job);
        return projectComicAiJob(link, job);
      } catch (error) {
        if (error instanceof ComicFailure) return {
          ...projectComicAiJob(link, { id: link.id, status: 'failed', stage: null, artifacts: {}, error: null }),
          error: error.code, resumable: false,
        };
        throw error;
      }
    },
    async list(ids: string[], active: boolean) {
      const url = await education.comicAiUrl();
      if (!url) return [];
      return Promise.all((await links.list(url, ids, active)).map(async link => {
        const job = await show(link, url);
        await republish(link, job);
        return { link, job };
      }));
    },
    async pipeline(book: ComicBook): Promise<ComicPipeline | null> {
      const [url, link] = await Promise.all([education.comicAiUrl(), links.latest(book)]);
      if (!url || link?.url !== url) return null;
      const job = await show(link, url);
      return { id: link.id, tasks: projectComicAiTasks(link, job), artifacts: visibleArtifacts(job) };
    },
    async rework(link: ComicAiLink, url: string, stage: ComicTaskStage, page: number, value: unknown) {
      if (value === undefined) return retry(link, url, stage, page);
      const job = await show(link, url);
      const story = storyboardResult(link, job);
      if (stage === 'image') {
        const panel = story?.panels[page - 1];
        if (!story || !panel || typeof value !== 'string' || !value.trim() || value.length > 800) throw new ComicFailure('script');
        const previous = job.artifacts.storyboard as ComicStoryboard;
        const panels = [...previous.panels];
        panels[page - 1] = { ...panels[page - 1]!, scene: value.trim() };
        return restart(link, url, { from: 'art', panel: page, previous: { storyboard: { ...previous, panels } } });
      }
      if (stage === 'lettering' || !job.artifacts[stage]) throw new ComicFailure('script');
      const from = COMIC_LLM_STAGES[COMIC_LLM_STAGES.indexOf(stage) + 1] ?? 'art';
      if (stage === 'summary') value = { ...(job.artifacts.summary as object), value };
      if (stage === 'storyboard') {
        const parsed = story && parseComicStoryboard(value, link.section, story.characters);
        if (!parsed) throw new ComicFailure('script');
        value = { ...story, ...parsed };
      }
      return restart(link, url, { from, previous: { [stage]: value } });
    },
    async result(link: ComicAiLink, url: string, stage: ComicTaskStage, page: number) {
      if (stage === 'image') return null;
      const job = await show(link, url);
      if (stage !== 'lettering') {
        const value = visibleArtifacts(job)[stage];
        return value == null ? null : { stage, value };
      }
      const story = storyboardResult(link, job);
      if (!story || !job.artifacts.lettering || page > story.panels.length) return null;
      return { stage, panel: withLettering(story, job).panels[page - 1], characters: story.characters };
    },
    art(link: ComicAiLink, url: string, stage: ComicTaskStage, page: number) {
      return client(url).png(link.id, page, stage === 'image' ? 'art' : undefined);
    },
    async cancel(link: ComicAiLink, url: string) {
      return projectComicAiJob(link, await client(url).cancel(link.id));
    },
  };
}
