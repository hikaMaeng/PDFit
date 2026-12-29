import { onViewerClose } from '../services/viewerAi.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyedWork } from '../services/keyedWork.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import {
  COMIC_LLM_STAGES, COMIC_PRODUCTION_STAGES, MAX_COMIC_PANELS, parseComicAssembledPages,
  parseComicBalloonRects, parseComicLayoutPreview, parseComicPanelEdit, parseComicStoryboard, parseComicTailEdit, STUDY_ID,
  type ComicSummaryOrigin,
  type ComicBook, type ComicError, type ComicJob, type ComicLlmStage, type ComicPipeline,
  type ComicSection, type ComicStoryboard, type ComicTask, type ComicTaskStage, type EducationSettings,
} from '../../common/protocol/study-comic/index.js';
import { publicationReview } from '../../common/protocol/study-comic/production.js';
import { isComicInternalBalloonPanel, parseComicBalloonEdit } from '../../common/protocol/study-comic/balloonEdit.js';
import { ComicFailure, correctedComicSource, type ComicSourceContext } from './source.js';
import type { StudyEducationStore } from './educationStore.js';
import type { StudyComicStore } from './store.js';
import type { ComicAiLink } from './comicAiLinks.js';
import { comicAiClient, ComicAiHttpFailure, type ComicAiJob, type ComicAiStage, type ComicAiRetry } from './comicAiClient.js';
import { followManualBatchRetry } from './batchState.js';
import { updateStudyBatch, wakeStudyBatchAfterHandoff } from './batchStorage.js';
import { productionSource } from './productionSource.js';
import { COMICAI_REFERENCE_LIMIT, type EducationSet, type EducationSetSnapshot, type ResolveComicAiText, type ComicAiTextSelection, type SetReference } from '../../common/protocol/study-comic/education.js';

type JobInput = {
  section: ComicSection;
  language: string;
  settings: EducationSettings;
  context?: ComicSourceContext;
  previous?: Partial<Record<ComicAiStage, unknown>>;
};

type SourceRefresh = {
  parentId: string;
  accepts: (raw: ComicAiJob, job: ComicJob) => boolean;
};

const idempotencyKey = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const imageStages = new Set(['art', 'review', 'lettering', 'assemble']);

function productionReferences(set: EducationSet): SetReference[] {
  const photos = new Map(set.settings.characters.map(character => [character.id, [] as SetReference[]]));
  for (const reference of set.references) photos.get(reference.profileId)?.push(reference);
  const byCharacter = [...photos.values()];
  const maximum = byCharacter.reduce((count, group) => Math.max(count, group.length), 0);
  const selected: SetReference[] = [];
  // Give each character a first photo before using spare slots for additional photos.
  for (let i = 0; i < maximum; i++) {
    for (const group of byCharacter) {
      const photo = group[i];
      if (!photo) continue;
      selected.push(photo);
      if (selected.length === COMICAI_REFERENCE_LIMIT) return selected;
    }
  }
  return selected;
}

function panelCount(job: ComicAiJob, kind: ComicAiLink['kind']) {
  const panels = (job.artifacts.storyboard as { panels?: unknown[] } | undefined)?.panels;
  if (!Array.isArray(panels)) return 0;
  return kind === 'production' ? panels.length : Math.min(panels.length, MAX_COMIC_PANELS);
}

function errorCode(job: ComicAiJob): ComicError | null {
  if (job.status !== 'failed') return null;
  return imageStages.has(job.stage ?? '') ? 'image' : 'script';
}

function productionDetails(link: ComicAiLink, job: ComicAiJob) {
  if (link.kind !== 'production') return undefined;
  const published = (job.artifacts.storyboard as ComicStoryboard | undefined)?.production;
  const title = (job.artifacts.episode_match as { episode?: { title?: unknown } } | undefined)?.episode?.title;
  const setName = published?.setName ?? job.setName ?? link.setName ?? undefined;
  const episodeTitle = published?.episodeTitle ?? (typeof title === 'string' ? title : undefined);
  return setName || episodeTitle ? { setName, episodeTitle } : undefined;
}

export function projectComicAiJob(link: ComicAiLink, job: ComicAiJob): ComicJob {
  const phase = job.status === 'succeeded' ? 'done' : job.status === 'failed' || job.status === 'cancelled' ? job.status
    : imageStages.has(job.stage ?? '') || job.artifacts.storyboard ? 'images' : 'script';
  const total = panelCount(job, link.kind);
  const done = phase === 'done' ? total :
    [...recordedPanels(link.kind === 'production' ? job.artifacts.review : job.artifacts.lettering)]
      .filter(panel => Number.isSafeInteger(panel) && panel >= 1 && panel <= total).length;
  return {
    kind: link.kind,
    production: productionDetails(link, job),
    id: link.id, bookTitle: link.filename, section: link.section, phase, running: job.status === 'running',
    scriptSkipped: link.kind !== 'production' && Boolean(job.artifacts.storyboard && !job.artifacts.summary), done, total,
    error: errorCode(job), resumable: job.status === 'failed' || job.status === 'cancelled',
    hasCheckpoints: Object.keys(job.artifacts).length > 0,
  };
}

export function parseComicAiTask(id: string) {
  const [jobId, stage, number, extra] = id.split(':');
  if (extra !== undefined || !STUDY_ID.test(jobId) || !/^(?:0|[1-9][0-9]*)$/.test(number ?? '')) return null;
  const page = Number(number);
  if (!Number.isSafeInteger(page)) return null;
  if (page === 0 ? ![...COMIC_LLM_STAGES, ...COMIC_PRODUCTION_STAGES].some(name => name === stage && name !== 'art') : stage !== 'image' && stage !== 'lettering') return null;
  return { jobId, stage: stage as ComicTaskStage, page };
}

function recordedPanels(artifact: unknown): Set<number> {
  const rows = (artifact as { panels?: Array<{ panel: number }> } | undefined)?.panels;
  return new Set(Array.isArray(rows) ? rows.flatMap(row => typeof row?.panel === 'number' ? [row.panel] : []) : []);
}

function reviewIssue(job: ComicAiJob, total: number) {
  if (job.status !== 'failed' || job.stage !== 'review' ||
    job.error?.code !== 'image' || typeof job.error.message !== 'string') return undefined;
  const match = /^image: panel ([1-9][0-9]*) did not pass review(?: with dialogue margins)?: ([\s\S]+)$/.exec(job.error.message);
  const panel = Number(match?.[1]);
  if (!Number.isSafeInteger(panel) || panel > total) return undefined;
  const observation = match?.[2]?.trim().slice(0, 1200);
  return observation ? { reviewPanel: panel, artObservation: observation } : undefined;
}

export function projectComicAiTasks(link: ComicAiLink, job: ComicAiJob): ComicTask[] {
  const production = productionDetails(link, job);
  const stages: Array<{ stage: ComicTaskStage; page: number; complete: boolean }> = [];
  const sequence: readonly ComicAiStage[] = link.kind === 'production' ? COMIC_PRODUCTION_STAGES : [...COMIC_LLM_STAGES, 'art', 'lettering'];
  const total = panelCount(job, link.kind);
  for (const stage of sequence) {
    if (stage === 'art' || stage === 'lettering') {
      const complete = recordedPanels(job.artifacts[stage]);
      for (let page = 1; page <= total; page++) {
        stages.push({ stage: stage === 'art' ? 'image' : stage, page, complete: complete.has(page) });
      }
    } else stages.push({ stage, page: 0, complete: job.artifacts[stage] !== undefined });
  }
  const activeStage = job.stage === 'art' || (job.stage === 'review' && link.kind !== 'production') ? 'image' : job.stage;
  const target = stages.findIndex(row => !row.complete && (activeStage ? row.stage === activeStage : !job.artifacts.storyboard || row.page > 0));
  return stages.map(({ stage, page, complete }, index) => ({
    stage, page, id: link.id + ':' + stage + ':' + page, jobId: link.id, bookTitle: link.filename, section: link.section,
    kind: link.kind, production,
    status: complete ? 'done' : index !== target || job.status === 'succeeded' ? 'pending' : job.status,
    error: index === target ? errorCode(job) : null,
    ...(index === target && link.kind === 'production' ? reviewIssue(job, total) : undefined),
    canRetry: index === target && (job.status === 'failed' || job.status === 'cancelled'),
  }));
}

function visibleArtifacts(job: ComicAiJob, link: ComicAiLink): ComicPipeline['artifacts'] {
  const { summary, objectives, scenario, visuals, storyboard } = job.artifacts;
  return {
    summary: (summary as { value?: unknown } | undefined)?.value, objectives,
    scenario: link.kind === 'production' ? scenario : scenario && { scenes: (scenario as { scenes?: unknown }).scenes }, visuals, storyboard,
    episode_match: job.artifacts.episode_match, layout: job.artifacts.layout, review: job.artifacts.review, assemble: job.artifacts.assemble,
  };
}

function reviewBalloonDraft(job: ComicAiJob, link: ComicAiLink): unknown {
  return link.kind === 'production' && (job.status === 'failed' || job.status === 'cancelled') ? job.balloonDraft : undefined;
}

function storyboardResult(link: ComicAiLink, job: ComicAiJob): ComicStoryboard | null {
  const story = job.artifacts.storyboard as Partial<ComicStoryboard> | undefined;
  if (!Array.isArray(story?.characters) || !story.characters.every(character =>
    character && typeof character.id === 'string' && typeof character.name === 'string' &&
    typeof character.persona === 'string' && typeof character.appearance === 'string') || typeof story.background !== 'string') return null;
  const parsed = parseComicStoryboard(story, link.section, story.characters, link.kind === 'production' ? 'production' : true);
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

// Batch and interactive routers can share the same account pool. Serialize
// provider mutations per section without making a DB connection their mutex.
const sectionWork = new WeakMap<object, KeyedWork>();

export function createComicAiJobs(store: StudyComicStore, education: StudyEducationStore,
  token: string | undefined, request?: typeof fetch, resolveText?: ResolveComicAiText, hasDefaultImage?: () => Promise<boolean | ComicAiTextSelection>,
  options?: { followManualBatchRetry: boolean; viewer?: AbortSignal }) {
  const links = store.comicAiLinks;
  const owner = store.batchPool ?? store;
  const work = sectionWork.get(owner) ?? new KeyedWork();
  sectionWork.set(owner, work);
  const sectionKey = (book: ComicBook) => JSON.stringify([book.folder, book.filename, book.key]);
  const client = (url: string) => comicAiClient(url, token, request);
  async function textSelection() {
    const selection = await resolveText?.();
    if (resolveText && !selection) throw new ComicFailure('educationLlm');
    return selection ?? undefined;
  }
  async function imageRouting(): Promise<{ pdfitImage?: true; pdfitImageSelection?: ComicAiTextSelection }> {
    if (!hasDefaultImage) return {};
    const selection = await hasDefaultImage();
    if (!selection) throw new ComicFailure('educationImage');
    return selection === true ? { pdfitImage: true } : { pdfitImage: true, pdfitImageSelection: selection };
  }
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
    return start(book, url, input.section, input.language, revision, sourceHash, 'episode',
      { kind: 'episode', input, through: 'lettering', from, references: photos, lettering: 'compose' },
      from ?? 'summary', input.previous ?? {});
  }

  function submitProduction(book: ComicBook, url: string, section: ComicSection, language: string,
    revision: string | null, sourceHash: string, library: EducationSetSnapshot, context: ComicSourceContext, bookSummary?: string,
    summaryOrigin?: ComicSummaryOrigin, refresh?: SourceRefresh) {
    const source = productionSource(section, context, book.filename, bookSummary, summaryOrigin);
    const set = { ...library.set, references: productionReferences(library.set) };
    return start(book, url, section, language, revision, sourceHash, 'production',
      { kind: 'production', input: { section, language, source }, library: { set, episodes: library.episodes }, through: 'assemble' },
      'objectives', {}, set.name, refresh);
  }

  function start(book: ComicBook, url: string, section: ComicSection, language: string, revision: string | null,
    sourceHash: string, kind: ComicAiLink['kind'], body: object, stage: ComicAiStage, artifacts: ComicAiJob['artifacts'], setName?: string,
    refresh?: SourceRefresh) {
    return work.run(sectionKey(book), async () => {
      const prior = await store.jobs.guard(book, async connection => {
        if (((await store.get(book, connection))?.revision ?? null) !== revision) throw new ComicFailure('changed');
        return links.latest(book, connection);
      });
      if (refresh) {
        const parent = prior?.id === refresh.parentId ? prior : await links.byId(refresh.parentId);
        const matches = (link: ComicAiLink | null): link is ComicAiLink => Boolean(link && link.kind === 'production' &&
          link.folder === book.folder && link.filename === book.filename && link.key === book.key &&
          link.url === url && link.language === language && link.setName === setName && !link.imported &&
          link.revision === null && !link.publishedRevision && isDeepStrictEqual(link.section, section));
        if (!matches(parent) || !matches(prior) || !correctedComicSource(parent.source, sourceHash) ||
          (prior.id !== parent.id && prior.source !== sourceHash)) throw new ComicFailure('changed');
        const verifiedJob = async (link: ComicAiLink) => {
          const job = await show(link, url);
          if ((job.kind !== undefined && job.kind !== link.kind) ||
            (job.setName != null && job.setName !== link.setName)) throw new ComicFailure('changed');
          return job;
        };
        const failed = await verifiedJob(parent);
        if (failed.status !== 'failed' || failed.stage !== 'scenario' ||
          !refresh.accepts(failed, projectComicAiJob(parent, failed))) throw new ComicFailure('changed');
        // A committed submission can predate the worker's queue update. Observe it without another POST.
        if (prior.id !== parent.id) return projectComicAiJob(prior, await verifiedJob(prior));
      } else if (prior?.url === url && !prior.imported) {
        try {
          const status = await show(prior, url);
          if (status.status === 'queued' || status.status === 'running') throw new ComicFailure('busy');
        } catch (error) {
          // An explicitly removed job cannot still be running. A transport outage leaves that unknown.
          if (!(error instanceof ComicAiHttpFailure && error.status === 404)) throw error;
        }
      }
      const remote = client(url);
      const input = { ...body, ...await imageRouting() };
      const payload = { ...input, ...(kind === 'production' ? { pdfitText: await textSelection() } : {}) };
      const key = idempotencyKey([book.folder, book.filename, book.key, revision, sourceHash, prior?.id, payload]);
      options?.viewer?.throwIfAborted();
      const id = await remote.start(payload, key);
      onViewerClose(options?.viewer, () => remote.cancel(id));
      if (id === refresh?.parentId) throw new ComicFailure('changed');
      return store.jobs.guard(book, async connection => {
        const latest = await links.latest(book, connection);
        if (latest?.id !== prior?.id || latest?.imported !== prior?.imported ||
            ((await store.get(book, connection))?.revision ?? null) !== revision) throw new ComicFailure('changed');
        const link = await links.add({ ...book, id, section, url, kind, language, revision, source: sourceHash, setName }, connection);
        return projectComicAiJob(link, { id, status: 'queued', stage, artifacts, error: null });
      });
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
    await work.run(sectionKey(link), async () => {
      const snapshot = await links.latest(link);
      if (snapshot?.id !== link.id || snapshot.imported) return;
      const remote = client(link.url);
      const production = link.kind === 'production';
      const pages = production ? parseComicAssembledPages(job.artifacts.assemble, story.panels.length) : null;
      if (production && !pages) throw new ComicFailure('image');
      if (pages?.[0]?.panelNumbers) {
        const layouts = parseComicLayoutPreview(job.artifacts.layout);
        if (layouts?.length !== pages.length || pages.some((page, i) => {
          const layout = layouts[i]!;
          return page.layoutId !== layout.layout.id || page.panelNumbers?.length !== layout.panelNumbers.length ||
            layout.panelNumbers.some((panel, j) => page.panelNumbers?.[j] !== panel);
        })) throw new ComicFailure('image');
      }
      const proof = pages ? publicationReview(job.artifacts.assemble, job.artifacts.storyboard, pages, story.panels) : undefined;
      if (proof === null) throw new ComicFailure('image');
      const details = productionDetails(link, job);
      const published = pages ? { ...story, assembledPages: pages,
        production: proof ? { ...details, volumeReview: proof } : details } : withLettering(story, job);
      const images = pages ? [] : await Promise.all(story.panels.map((_, index) => remote.png(link.id, index + 1)));
      // Stage bounded batches on private local storage. A volume may contain
      // many large pages. Never retain an entire assembled volume in memory.
      const directory = pages ? await mkdtemp(join(tmpdir(), 'pdfit-comic-')) : undefined;
      try {
        if (pages && directory) {
          for (let offset = 0; offset < pages.length; offset += 4) {
            const batch = pages.slice(offset, offset + 4);
            const results = await Promise.allSettled(batch.map(async ({ page, width, height }) => {
              const png = await remote.page(link.id, page);
              const metadata = await sharp(png).metadata().catch(() => null);
              if (metadata?.width !== width || metadata.height !== height) throw new ComicFailure('image');
              await writeFile(join(directory, String(page)), png, { flag: 'wx', mode: 0o600 });
            }));
            for (const result of results) if (result.status === 'rejected') throw result.reason;
          }
        }
        await store.jobs.guard(link, async connection => {
          const current = await links.latest(link, connection);
          if (current?.id !== link.id || current.imported) return;
          if (((await store.get(link, connection))?.revision ?? null) !== link.revision) throw new ComicFailure('changed');
          const revision = await store.save(link, link.revision, link.source, story, { storyboard: published, images }, connection);
          if (!revision) throw new ComicFailure('changed');
          if (pages && directory) for (const { page } of pages) {
            await store.saveAssembledPage(link, page, await readFile(join(directory, String(page))), connection);
          }
          await links.imported(link.id, connection, revision);
        });
      } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
      }
    });
  }

  async function restart(link: ComicAiLink, url: string, retry: ComicAiRetry) {
    let handedOff = false;
    return work.run(sectionKey(link), async () => {
      const expected = await store.jobs.guard(link, async connection => {
        const latest = await links.latest(link, connection);
        if (latest?.id !== link.id || latest.imported !== link.imported) throw new ComicFailure('changed');
        const revision = (await store.get(link, connection))?.revision ?? null;
        if ((link.imported ? link.publishedRevision ?? revision : link.revision) !== revision) throw new ComicFailure('changed');
        return revision;
      });
      const job = await show(link, url);
      if (job.status === 'queued' || job.status === 'running') throw new ComicFailure('busy');
      if (retry.panel !== undefined && retry.panel > panelCount(job, link.kind)) throw new ComicFailure('script');
      if (!retry.from && (job.status !== 'failed' && job.status !== 'cancelled')) throw new ComicFailure('changed');
      // ComicAI accepts a cut-specific redraw only after the Art stage has committed.
      const incompleteArt = link.kind === 'production' && job.stage === 'art' && !job.artifacts.art
        && !retry.panelEdit && !retry.previous && retry.from === 'art';
      const input = { ...retry, ...await imageRouting() };
      if (incompleteArt) delete input.panel;
      const payload = { ...input, ...(link.kind === 'production' ? { pdfitText: await textSelection() } : {}) };
      options?.viewer?.throwIfAborted();
      const id = await client(url).retry(link.id, payload, idempotencyKey([link.id, payload]));
      onViewerClose(options?.viewer, () => client(url).cancel(id));
      const result = await store.jobs.guard(link, async connection => {
        const latest = await links.latest(link, connection);
        if (latest?.id !== link.id || latest.imported !== link.imported ||
            ((await store.get(link, connection))?.revision ?? null) !== expected) throw new ComicFailure('changed');
        const next = await links.add({ ...link, id, setName: job.setName ?? link.setName, revision: expected }, connection);
        if (options?.followManualBatchRetry && job.status === 'failed' && link.kind === 'production') {
          await updateStudyBatch(connection, batch => {
            handedOff = followManualBatchRetry(batch, link, link.id, next.id);
            return batch;
          });
        }
        return projectComicAiJob(next, { id, status: 'queued', stage: retry.from ?? null, artifacts: retry.previous ?? {}, error: null });
      });
      if (handedOff) wakeStudyBatchAfterHandoff(store.batchPool);
      return result;
    });
  }

  function retry(link: ComicAiLink, url: string, stage?: ComicTaskStage, page?: number) {
    const from = stage === 'image' ? 'art' : stage;
    const allowed: readonly ComicAiStage[] = link.kind === 'production' ? COMIC_PRODUCTION_STAGES : [...COMIC_LLM_STAGES, 'art', 'lettering'];
    if (from && !allowed.includes(from)) throw new ComicFailure('script');
    return restart(link, url, { from, panel: page || undefined });
  }

  return {
    requireUrl, submit, submitProduction, target, retry,
    async latest(book: ComicBook) {
      const [url, link] = await Promise.all([education.comicAiUrl(), links.latest(book)]);
      if (!url || link?.url !== url) return null;
      if (link.imported) {
        const stored = await store.get(book);
        if (stored?.published && (!link.publishedRevision || link.publishedRevision === stored.imageRevision)) {
          return projectComicAiJob(link, { id: link.id, status: 'succeeded', stage: link.kind === 'production' ? 'assemble' : 'lettering',
            artifacts: { storyboard: stored.published }, error: null });
        }
      }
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
      return { id: link.id, kind: link.kind, tasks: projectComicAiTasks(link, job), artifacts: visibleArtifacts(job, link),
        balloonDraft: reviewBalloonDraft(job, link) };
    },
    async rework(link: ComicAiLink, url: string, stage: ComicTaskStage, page: number, value: unknown) {
      if (value === undefined) return retry(link, url, stage, page);
      const job = await show(link, url);
      const story = storyboardResult(link, job);
      if (stage === 'review' && link.kind === 'production') {
        if (!story || page !== 0) throw new ComicFailure('script');
        const layout = job.artifacts.layout;
        if (value && typeof value === 'object' && 'balloonEdit' in value) {
          const balloonEdit = Object.keys(value).length === 1 &&
            parseComicBalloonEdit(value.balloonEdit, story, layout, reviewBalloonDraft(job, link));
          if (!balloonEdit || !recordedPanels(job.artifacts.art).has(balloonEdit.panel)) throw new ComicFailure('script');
          return restart(link, url, { from: 'review', balloonEdit });
        }
        if (value && typeof value === 'object' && 'marginPanel' in value) {
          const { marginPanel } = value;
          if (Object.keys(value).length !== 1 || typeof marginPanel !== 'number' ||
            !Number.isSafeInteger(marginPanel) || !story.panels[marginPanel - 1] ||
            isComicInternalBalloonPanel(layout, marginPanel)) throw new ComicFailure('script');
          return restart(link, url, { from: 'review', marginPanel });
        }
        const tailEdit = parseComicTailEdit(value, story);
        if (!tailEdit || isComicInternalBalloonPanel(layout, tailEdit.panel)) throw new ComicFailure('script');
        return restart(link, url, { from: 'review', tailEdit });
      }
      if (stage === 'image') {
        const panel = story?.panels[page - 1];
        if (!story || !panel) throw new ComicFailure('script');
        if (typeof value !== 'string') {
          const panelEdit = link.kind === 'production' ? parseComicPanelEdit(value) : null;
          if (!panelEdit) throw new ComicFailure('script');
          return restart(link, url, { from: 'art', panel: page, panelEdit });
        }
        if (!value.trim() || value.length > 800) throw new ComicFailure('script');
        const previous = job.artifacts.storyboard as ComicStoryboard;
        const panels = [...previous.panels];
        panels[page - 1] = { ...panels[page - 1]!, scene: value.trim() };
        return restart(link, url, { from: 'art', panel: page, previous: { storyboard: { ...previous, panels } } });
      }
      if (stage === 'lettering' || !job.artifacts[stage] ||
        (link.kind === 'production' && stage !== 'scenario' && stage !== 'storyboard')) throw new ComicFailure('script');
      const sequence: readonly ComicAiStage[] = link.kind === 'production' ? COMIC_PRODUCTION_STAGES : COMIC_LLM_STAGES;
      const from = sequence[sequence.indexOf(stage) + 1] ?? 'art';
      if (stage === 'summary') value = { ...(job.artifacts.summary as object), value };
      if (stage === 'storyboard') {
        const parsed = story && parseComicStoryboard(value, link.section, story.characters, link.kind === 'production' ? 'production' : false);
        if (!parsed) throw new ComicFailure('script');
        value = { ...story, ...parsed };
      }
      return restart(link, url, { from, previous: { [stage]: value } });
    },
    async result(link: ComicAiLink, url: string, stage: ComicTaskStage, page: number) {
      if (stage === 'image') return null;
      const job = await show(link, url);
      if (stage !== 'lettering') {
        const value = visibleArtifacts(job, link)[stage];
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
