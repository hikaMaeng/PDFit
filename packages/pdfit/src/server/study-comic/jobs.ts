import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { COMIC_LLM_STAGES, type ComicBook, type ComicError, type ComicJob, type ComicLlmStage, type ComicSection,
  type ComicRejectedArt, type ComicStoryboard, type ComicTask, type EducationSettings } from '../../common/protocol/study-comic/index.js';
import { displayArtifacts, validateComicStage, type StageArtifacts } from './pipeline.js';
import type { ArtCandidate } from './artReview.js';
import type { LetteredArt } from './balloons.js';
import { ComicFailure } from './source.js';

type ComicTaskStage = ComicLlmStage | 'image' | 'lettering';
export type ComicJobInput = {
  book: ComicBook;
  section: ComicSection;
  version: string;
  source: string;
  revision: string | null;
  language: string;
  settings: EducationSettings | null;
};
export type ComicClaim = ComicJobInput & { jobId: string; id: string; stage: ComicTaskStage; page: number; slot: number; attempt: string };
export type ComicQueue = 'llm' | 'image';
export const SAVED_COMIC_DRAFT_VERSION = 'saved-comic-draft';
export const MANUAL_COMIC_SOURCE = 'manual';
export type ManualComicPage = { image: Buffer; sourceComposed?: boolean; artReview?: Omit<ArtCandidate, 'image'> | null; lettering: LetteredArt | null }
  | { candidate: { from: number; attempt: string; use: boolean } } | null;
type Publication = { storyboard: ComicStoryboard; images: Buffer[] };
type JobRow = ComicJobInput & { id: string; total: number; phase: ComicJob['phase'] };
type Save = (book: ComicBook, previous: string | null, source: string, draft: ComicStoryboard,
  publication?: Publication | null, connection?: PoolClient) => Promise<string | null>;
const jobColumns = `id, filename AS "bookTitle", section, phase,
  EXISTS (SELECT 1 FROM study_comic_tasks WHERE job_id=study_comic_jobs.id AND status='running') AS running,
  script_skipped AS "scriptSkipped", done, total, error,
  pipeline_version>0 AND (phase IN ('failed','cancelled') OR (phase='draft' AND total>0)) AS resumable,
  EXISTS (SELECT 1 FROM study_comic_tasks WHERE job_id=study_comic_jobs.id AND status='done') AS "hasCheckpoints"`;
const active = `phase IN ('script','images')`;
const waiting = `status IN ('queued','running')`;
const taskQueue = (queue: ComicQueue) => queue === 'image' ? "stage='image'" : "stage<>'image'";
const terminalRetry = "status IN ('failed','cancelled','pending')";
const rejectedArt = `image.stage='image' AND image.status='failed' AND image.error='image' AND image.image IS NOT NULL
  AND image.art_review->>'round'='2' AND (image.art_review->'review'->>'action'='missing' OR image.art_review->'review'->>'prop'='missing')`;

export function createStudyComicJobs(db: Pool, save: Save) {
  async function transaction<T>(client: PoolClient, work: () => Promise<T>) {
    await client.query('BEGIN');
    try {
      const result = await work();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  async function withBook<T>(book: ComicBook, work: (client: PoolClient) => Promise<T>) {
    const client = await db.connect();
    try {
      return await transaction(client, async () => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7519))', [JSON.stringify([book.folder, book.filename, book.key])]);
        return work(client);
      });
    } finally { client.release(); }
  }
  async function guard<T>(book: ComicBook, work: (client: PoolClient) => Promise<T>) {
    return withBook(book, async (client) => {
      const result = await client.query(`SELECT 1 FROM study_comic_jobs WHERE folder=$1 AND filename=$2 AND section_key=$3 AND ${active}`,
        [book.folder, book.filename, book.key]);
      if (result.rowCount) throw new ComicFailure('busy');
      return work(client);
    });
  }
  async function lockedJob(client: PoolClient, id: string): Promise<JobRow | null> {
    const { rows } = await client.query<Omit<JobRow, 'book'> & { folder: string; filename: string; key: string }>(
      `SELECT id, folder, filename, section_key AS key, section, version, source, revision, language, settings, total, phase
        FROM study_comic_jobs WHERE id=$1 FOR UPDATE`, [id]);
    const row = rows[0];
    if (!row) return null;
    const { folder, filename, key, ...job } = row;
    return { ...job, book: { folder, filename, key } };
  }
  async function readJob(client: Pool | PoolClient, id: string) {
    const { rows } = await client.query<ComicJob>(`SELECT ${jobColumns} FROM study_comic_jobs WHERE id=$1`, [id]);
    return rows[0] ?? null;
  }
  async function latestId(client: PoolClient, book: ComicBook) {
    const { rows } = await client.query<{ id: string }>(`SELECT id FROM study_comic_jobs
      WHERE folder=$1 AND filename=$2 AND section_key=$3 ORDER BY created_at DESC, queue_order DESC LIMIT 1`,
    [book.folder, book.filename, book.key]);
    return rows[0]?.id;
  }
  async function currentRevision(client: PoolClient, book: ComicBook) {
    const { rows } = await client.query<{ revision: string }>('SELECT revision FROM study_comics WHERE folder=$1 AND filename=$2 AND section_key=$3',
      [book.folder, book.filename, book.key]);
    return rows[0]?.revision ?? null;
  }
  async function artifacts(id: string, client: Pool | PoolClient = db): Promise<StageArtifacts> {
    const { rows } = await client.query<{ stage: ComicLlmStage; output: unknown }>(
      "SELECT stage,output FROM study_comic_tasks WHERE job_id=$1 AND status='done' AND page=0", [id]);
    return Object.fromEntries(rows.map(({ stage, output }) => [stage, output]));
  }
  async function newTask(client: PoolClient, jobId: string, stage: ComicTaskStage, page = 0) {
    await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status) VALUES ($1,$2,$3,$4,'queued')",
      [randomUUID(), jobId, stage, page]);
  }
  async function copyLlmCheckpoints(client: PoolClient, target: string, source: string, stages: readonly ComicLlmStage[]) {
    await client.query(`INSERT INTO study_comic_tasks(id,job_id,stage,page,status,output,checkpoint)
      SELECT gen_random_uuid(),$1,stage,0,'done',output,TRUE FROM study_comic_tasks
      WHERE job_id=$2 AND status='done' AND stage=ANY($3::text[]) ORDER BY array_position($3::text[], stage)`,
    [target, source, stages]);
  }
  async function imageTasks(client: PoolClient, jobId: string, total: number) {
    await client.query(`INSERT INTO study_comic_tasks(id,job_id,stage,page,status)
      SELECT gen_random_uuid(),$1,'image',page,'queued' FROM generate_series(1,$2::int) page`, [jobId, total]);
  }
  async function nextAfter(client: PoolClient, job: Pick<JobRow, 'id' | 'book' | 'revision' | 'source'>,
    stage: ComicLlmStage, output: unknown) {
    if (stage !== 'storyboard') {
      const next = COMIC_LLM_STAGES[COMIC_LLM_STAGES.indexOf(stage) + 1]!;
      await newTask(client, job.id, next);
      return;
    }
    const draft = output as ComicStoryboard;
    const revision = await save(job.book, job.revision, job.source, draft, undefined, client);
    if (!revision) throw new ComicFailure('changed');
    await client.query("UPDATE study_comic_jobs SET revision=$2, total=$3, phase='images' WHERE id=$1",
      [job.id, revision, draft.panels.length]);
    await imageTasks(client, job.id, draft.panels.length);
  }
  async function refresh(client: PoolClient, id: string) {
    await client.query(`WITH stats AS (
      SELECT count(*) FILTER (WHERE ${waiting}) AS open,
        bool_or(status='running') AS running,
        max(error) FILTER (WHERE status='failed') AS error,
        bool_or(status='failed') AS failed,
        bool_or(status='cancelled') AS cancelled,
        bool_or(status='pending') AS pending
      FROM study_comic_tasks WHERE job_id=$1
    )
    UPDATE study_comic_jobs j SET done=(SELECT count(*) FROM study_comic_tasks image
      LEFT JOIN study_comic_tasks lettering ON lettering.job_id=image.job_id AND lettering.page=image.page AND lettering.stage='lettering'
      WHERE image.job_id=j.id AND image.stage='image' AND image.status='done' AND (lettering.id IS NULL OR lettering.status='done')),
      running=coalesce(stats.running,FALSE),
      phase=CASE WHEN stats.open>0 THEN CASE WHEN j.total>0 THEN 'images' ELSE 'script' END
        WHEN stats.failed THEN 'failed' WHEN stats.cancelled THEN 'cancelled' WHEN stats.pending OR j.total=0 AND stats.open=0
          THEN 'draft' ELSE 'done' END,
      error=CASE WHEN stats.open=0 THEN stats.error END, updated_at=clock_timestamp()
    FROM stats WHERE j.id=$1`, [id]);
  }
  async function insertJob(client: PoolClient, input: ComicJobInput, revision: string | null, total: number) {
    const { book, section, version, source, language, settings } = input;
    const id = randomUUID();
    await client.query(`INSERT INTO study_comic_jobs
      (id,folder,filename,section_key,section,version,source,revision,language,settings,phase,script_skipped,total,pipeline_version,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1,clock_timestamp())`,
    [id, book.folder, book.filename, book.key, section, version, source, revision, language, settings,
      total ? 'images' : 'script', total > 0, total]);
    return id;
  }

  async function publishIfReady(client: PoolClient, job: JobRow, draft: ComicStoryboard) {
    await refresh(client, job.id);
    if ((await readJob(client, job.id))?.phase !== 'done') return;
    const { rows } = await client.query<{ image: Buffer; output: LetteredArt['balloons'] | null; composed: boolean }>(
      `SELECT coalesce(lettering.image,image.image) AS image, coalesce(lettering.output,image.output) AS output, coalesce(lettering.composed,FALSE) AS composed
      FROM study_comic_tasks image LEFT JOIN study_comic_tasks lettering
        ON lettering.job_id=image.job_id AND lettering.page=image.page AND lettering.stage='lettering'
      WHERE image.job_id=$1 AND image.stage='image' ORDER BY image.page`, [job.id]);
    if (rows.length !== job.total || rows.some((row) => !Buffer.isBuffer(row.image))) throw new ComicFailure('image');
    const storyboard = { ...draft, panels: draft.panels.map((panel, index) => {
      const balloons = rows[index]?.output;
      return balloons ? { ...panel, balloons, ...(rows[index]?.composed ? { composedLettering: true } : {}) } : panel;
    }) };
    const revision = await save(job.book, job.revision, job.source, draft, { storyboard, images: rows.map((row) => row.image) }, client);
    if (!revision) throw new ComicFailure('changed');
    await client.query("UPDATE study_comic_jobs SET revision=$2 WHERE id=$1", [job.id, revision]);
    await client.query(`UPDATE study_comic_tasks t SET image=NULL FROM study_comic_jobs old, study_comic_jobs recent
      WHERE t.job_id=old.id AND old.folder=$1 AND old.filename=$2 AND old.section_key=$3
        AND recent.id=$4 AND (old.created_at,old.queue_order)<(recent.created_at,recent.queue_order) AND t.image IS NOT NULL`,
    [job.book.folder, job.book.filename, job.book.key, job.id]);
  }

  return {
    async ensureSchema() {
      const client = await db.connect();
      try {
        await transaction(client, async () => {
          await client.query('SELECT pg_advisory_xact_lock(51933123)');
          await client.query(`
            CREATE TABLE IF NOT EXISTS study_comic_jobs (
              id UUID PRIMARY KEY, folder TEXT NOT NULL, filename TEXT NOT NULL, section_key TEXT NOT NULL,
              section JSONB NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, revision UUID,
              language TEXT NOT NULL, settings JSONB, phase TEXT NOT NULL, running BOOLEAN NOT NULL DEFAULT FALSE,
              script_skipped BOOLEAN NOT NULL, done INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
              error TEXT, images BYTEA[] NOT NULL DEFAULT '{}', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
              created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
              FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
            );
            ALTER TABLE study_comic_jobs ADD COLUMN IF NOT EXISTS pipeline_version INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE study_comic_jobs ADD COLUMN IF NOT EXISTS queue_order BIGINT GENERATED BY DEFAULT AS IDENTITY;
            CREATE UNIQUE INDEX IF NOT EXISTS study_comic_jobs_one_active_section
              ON study_comic_jobs(folder, filename, section_key) WHERE ${active};
            CREATE INDEX IF NOT EXISTS study_comic_jobs_book_order
              ON study_comic_jobs(folder, filename, section_key, created_at DESC, queue_order DESC);

            CREATE TABLE IF NOT EXISTS study_comic_tasks (
              id UUID PRIMARY KEY, job_id UUID NOT NULL REFERENCES study_comic_jobs(id) ON DELETE CASCADE,
              stage TEXT NOT NULL, page INTEGER NOT NULL CHECK (page>=0), status TEXT NOT NULL,
              output JSONB, image BYTEA, slot INTEGER, error TEXT, queue_order BIGSERIAL,
              checkpoint BOOLEAN NOT NULL DEFAULT FALSE,
              UNIQUE (job_id, stage, page)
            );
            CREATE INDEX IF NOT EXISTS study_comic_tasks_claim ON study_comic_tasks(queue_order) WHERE status='queued';
            CREATE INDEX IF NOT EXISTS study_comic_tasks_slot ON study_comic_tasks(slot) WHERE status='running';
            ALTER TABLE study_comic_tasks ADD COLUMN IF NOT EXISTS checkpoint BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE study_comic_tasks ADD COLUMN IF NOT EXISTS composed BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE study_comic_tasks ADD COLUMN IF NOT EXISTS art_review JSONB;

            INSERT INTO study_comic_tasks(id,job_id,stage,page,status)
              SELECT gen_random_uuid(),id,'summary',0,'queued' FROM study_comic_jobs
              WHERE pipeline_version=0 AND phase='script';
            INSERT INTO study_comic_tasks(id,job_id,stage,page,status,output,checkpoint)
              SELECT gen_random_uuid(),j.id,'storyboard',0,'done',c.draft,TRUE
              FROM study_comic_jobs j JOIN study_comics c USING (folder, filename, section_key)
              WHERE j.pipeline_version=0 AND j.phase='images' AND c.revision=j.revision;
            INSERT INTO study_comic_tasks(id,job_id,stage,page,status,error,image)
              SELECT gen_random_uuid(),j.id,'image',p.n,
                CASE WHEN p.n<=j.done AND j.images[p.n] IS NOT NULL THEN 'done'
                  WHEN j.running AND p.n=j.done+1 THEN 'failed' ELSE 'queued' END,
                CASE WHEN j.running AND p.n=j.done+1 THEN 'image' END, j.images[p.n]
              FROM study_comic_jobs j CROSS JOIN LATERAL generate_series(1,j.total) p(n)
              WHERE j.pipeline_version=0 AND j.phase='images';
          `);
          const { rows } = await client.query<{ id: string }>(
            `SELECT id FROM study_comic_jobs WHERE pipeline_version=0 AND ${active}`);
          for (const { id } of rows) await refresh(client, id);
          await client.query("UPDATE study_comic_jobs SET pipeline_version=1, images='{}' WHERE pipeline_version=0 AND EXISTS (SELECT 1 FROM study_comic_tasks WHERE job_id=study_comic_jobs.id)");
        });
      } finally { client.release(); }
    },
    guard,

    async latest({ folder, filename, key }: ComicBook) {
      const { rows } = await db.query<ComicJob>(`SELECT ${jobColumns} FROM study_comic_jobs
        WHERE folder=$1 AND filename=$2 AND section_key=$3 ORDER BY created_at DESC, queue_order DESC LIMIT 1`, [folder, filename, key]);
      return rows[0] ?? null;
    },

    async list(ids: string[], includeActive = false) {
      const { rows } = await db.query<ComicJob>(`SELECT ${jobColumns} FROM study_comic_jobs
        WHERE id=ANY($1::uuid[]) OR ($2 AND ${active}) ORDER BY created_at, queue_order`, [ids, includeActive]);
      return rows;
    },

    async tasks(ids: string[], includeActive = false, includeCheckpoints: boolean | string = false) {
      const { rows } = await db.query<ComicTask>(`SELECT t.id, t.job_id AS "jobId", j.filename AS "bookTitle", j.section,
        t.stage, t.page, t.status, t.error, t.art_review->'review'->>'observation' AS "artObservation",
        t.status IN ('failed','cancelled','pending') AND NOT EXISTS (
          SELECT 1 FROM study_comic_jobs newer WHERE newer.folder=j.folder AND newer.filename=j.filename
            AND newer.section_key=j.section_key AND (newer.created_at,newer.queue_order)>(j.created_at,j.queue_order)) AS "canRetry"
        FROM study_comic_jobs j JOIN study_comic_tasks t ON t.job_id=j.id
        WHERE (j.id=ANY($1::uuid[]) OR ($2 AND j.${active})) AND ($3 OR (j.id=$4 AND t.status='done') OR (NOT t.checkpoint AND t.status<>'pending'))
        ORDER BY t.queue_order`, [ids, includeActive, includeCheckpoints === true, typeof includeCheckpoints === 'string' ? includeCheckpoints : null]);
      return rows;
    },

    artifacts,

    async usesSavedDraft(id: string) {
      const result = await db.query('SELECT 1 FROM study_comic_jobs WHERE id=$1 AND version=$2', [id, SAVED_COMIC_DRAFT_VERSION]);
      return Boolean(result.rowCount);
    },

    enqueue(input: ComicJobInput, edited?: ComicStoryboard) {
      const { book, revision, source } = input;
      return guard(book, async (client) => {
        if (await currentRevision(client, book) !== revision) throw new ComicFailure('changed');
        const priorId = edited ? await latestId(client, book) : undefined;
        const prior = priorId ? await lockedJob(client, priorId) : null;
        const previous = prior?.source === source &&
          (prior.version === input.version || input.version === SAVED_COMIC_DRAFT_VERSION) ? prior : null;
        const prepared = edited ? await save(book, revision, source, edited, undefined, client) : revision;
        if (edited && !prepared) throw new ComicFailure('changed');
        const id = await insertJob(client, { ...input, settings: previous?.settings ?? input.settings, language: previous?.language ?? input.language },
          prepared, edited?.panels.length ?? 0);
        if (edited) {
          if (previous) await copyLlmCheckpoints(client, id, previous.id, COMIC_LLM_STAGES.slice(0, -1));
          await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status,output,checkpoint) VALUES ($1,$2,'storyboard',0,'done',$3,TRUE)",
            [randomUUID(), id, edited]);
          await imageTasks(client, id, edited.panels.length);
        } else await newTask(client, id, 'summary');
        return (await readJob(client, id))!;
      });
    },

    saveManual(input: ComicJobInput, draft: ComicStoryboard, pages: ManualComicPage[], stopActive: boolean) {
      return withBook(input.book, async (client) => {
        const prior = await latestId(client, input.book);
        const previous = prior ? await lockedJob(client, prior) : null;
        if (await currentRevision(client, input.book) !== input.revision) throw new ComicFailure('changed');
        if (!stopActive && (previous?.phase === 'script' || previous?.phase === 'images')) throw new ComicFailure('busy');
        const stopped = prior ? (await client.query<{ id: string; slot: number | null }>(`WITH pending AS (
          SELECT id,slot FROM study_comic_tasks WHERE job_id=$1 AND ${waiting} FOR UPDATE
        ) UPDATE study_comic_tasks t SET status='cancelled',slot=NULL FROM pending p WHERE t.id=p.id RETURNING p.id,p.slot`, [prior])).rows : [];
        if (prior && stopped.length) await refresh(client, prior);
        const revision = await save(input.book, input.revision, input.source, draft, draft.panels.length ? undefined : null, client);
        if (!revision) throw new ComicFailure('changed');
        const id = await insertJob(client, input, revision, draft.panels.length);
        if (prior) await copyLlmCheckpoints(client, id, prior, COMIC_LLM_STAGES.slice(0, -1));
        await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status,output,checkpoint) VALUES ($1,$2,'storyboard',0,'done',$3,TRUE)",
          [randomUUID(), id, draft]);
        for (const [index, page] of pages.entries()) {
          if (page && 'candidate' in page) {
            const { from, attempt, use } = page.candidate;
            if (!previous || previous.revision !== input.revision) throw new ComicFailure('changed');
            const copied = await client.query(`INSERT INTO study_comic_tasks(id,job_id,stage,page,status,error,image,composed,art_review)
              SELECT gen_random_uuid(),$1,'image',$2,CASE WHEN $3 THEN 'done' ELSE 'failed' END,
                CASE WHEN $3 THEN NULL ELSE 'image' END,image.image,TRUE,
                CASE WHEN $3 THEN image.art_review || '{"acceptedByEditor":true}'::jsonb ELSE image.art_review END
              FROM study_comic_tasks image WHERE image.job_id=$4 AND image.page=$5 AND image.queue_order::text=$6 AND ${rejectedArt}`,
            [id, index + 1, use, previous.id, from, attempt]);
            if (!copied.rowCount) throw new ComicFailure('changed');
            if (use) await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status) VALUES ($1,$2,'lettering',$3,'pending')",
              [randomUUID(), id, index + 1]);
            continue;
          }
          await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status,image,composed,art_review) VALUES ($1,$2,'image',$3,$4,$5,$6,$7)",
            [randomUUID(), id, index + 1, page ? 'done' : 'pending', page?.image ?? null, Boolean(page?.sourceComposed), page?.artReview ?? null]);
          if (page) await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status,image,output,composed) VALUES ($1,$2,'lettering',$3,$4,$5,$6,$7)",
            [randomUUID(), id, index + 1, page.lettering ? 'done' : 'pending',
              page.lettering?.image ?? null, page.lettering && JSON.stringify(page.lettering.balloons), Boolean(page.lettering?.composed)]);
        }
        const job = await lockedJob(client, id);
        await publishIfReady(client, job!, draft);
        return stopped;
      });
    },

    async editorImages(book: ComicBook, revision: string) {
      const { rows } = await db.query<{ page: number; balloons: LetteredArt['balloons'] | null; candidate: ComicRejectedArt | null }>(`
        SELECT image.page, coalesce(lettering.output,image.output) AS balloons, CASE WHEN image.status='failed' THEN
          jsonb_build_object('attempt',image.queue_order::text,'observation',image.art_review->'review'->>'observation') END AS candidate
        FROM (
          SELECT id,revision FROM study_comic_jobs WHERE (folder,filename,section_key)=($1,$2,$3)
          ORDER BY created_at DESC,queue_order DESC LIMIT 1
        ) job JOIN study_comic_tasks image ON image.job_id=job.id AND image.stage='image' AND image.image IS NOT NULL
          AND (image.status='done' OR (${rejectedArt}))
        LEFT JOIN study_comic_tasks lettering ON lettering.job_id=job.id AND lettering.stage='lettering' AND lettering.page=image.page
        WHERE job.revision=$4 ORDER BY image.page`, [book.folder, book.filename, book.key, revision]);
      return rows;
    },

    async editorCandidate(book: ComicBook, revision: string, page: number, attempt: string) {
      const { rows } = await db.query<{ image: Buffer }>(`SELECT image.image FROM
        (SELECT id,revision FROM study_comic_jobs WHERE (folder,filename,section_key)=($1,$2,$3)
         ORDER BY created_at DESC,queue_order DESC LIMIT 1) job JOIN study_comic_tasks image ON image.job_id=job.id
        WHERE job.revision=$4 AND image.page=$5 AND image.queue_order::text=$6 AND ${rejectedArt}`,
      [book.folder, book.filename, book.key, revision, page, attempt]);
      return rows[0]?.image;
    },

    async editorArtwork(book: ComicBook, revision: string, page: number) {
      const { rows } = await db.query<{ id: string; image: Buffer; lettered: Buffer | null; composed: boolean; sourceComposed: boolean; artReview: Omit<ArtCandidate, 'image'> | null; balloons: LetteredArt['balloons'] | null }>(`
        SELECT job.id, image.image, image.composed AS "sourceComposed", image.art_review AS "artReview", lettering.image AS lettered, coalesce(lettering.composed,FALSE) AS composed, coalesce(lettering.output,image.output) AS balloons
        FROM (
          SELECT id,revision FROM study_comic_jobs WHERE (folder,filename,section_key)=($1,$2,$3)
          ORDER BY created_at DESC,queue_order DESC LIMIT 1
        ) job JOIN study_comic_tasks image ON image.job_id=job.id AND image.stage='image' AND image.page=$5
          AND image.status='done' AND image.image IS NOT NULL
        LEFT JOIN study_comic_tasks lettering ON lettering.job_id=job.id AND lettering.stage='lettering' AND lettering.page=image.page
        WHERE job.revision=$4`, [book.folder, book.filename, book.key, revision, page]);
      return rows[0] ?? null;
    },

    rework(input: ComicJobInput, from: string, stage: ComicTaskStage, page: number, value: unknown) {
      const { book, revision } = input;
      return guard(book, async (client) => {
        if (await latestId(client, book) !== from || await currentRevision(client, book) !== revision) throw new ComicFailure('changed');
        const previous = await lockedJob(client, from);
        if (!previous || previous.source !== input.source ||
            (previous.version !== input.version && previous.version !== SAVED_COMIC_DRAFT_VERSION) || previous.revision !== revision) {
          throw new ComicFailure('changed');
        }
        const saved = await artifacts(from, client);
        const panelStage = stage === 'image' || stage === 'lettering';
        const imageDraft = panelStage ? saved.storyboard as ComicStoryboard | undefined : undefined;
        const stageIndex = COMIC_LLM_STAGES.indexOf(stage as ComicLlmStage);
        const prefix = COMIC_LLM_STAGES.slice(0, panelStage ? undefined : stageIndex);
        const total = panelStage ? previous.total : 0;
        const settings = previous.settings ?? input.settings;
        const editingStoryboard = stage === 'storyboard' && value !== undefined && Boolean(saved.storyboard);
        if (!settings || (panelStage && (!imageDraft || page > total)) ||
            (!panelStage && (stageIndex < 0 || (!editingStoryboard && prefix.some((step) => !saved[step]))))) {
          throw new ComicFailure('script');
        }
        const id = await insertJob(client, { ...input, settings, language: previous.language }, revision, total);
        await copyLlmCheckpoints(client, id, from, prefix);
        if (panelStage) {
          if (stage === 'image' && imageDraft && value !== undefined) {
            const panels = imageDraft.panels.map((panel, index) => index === page - 1 ? { ...panel, scene: value } : panel);
            const draft = validateComicStage('storyboard', previous.section, settings, saved, { ...imageDraft, panels });
            const updatedRevision = await save(book, revision, previous.source, draft as ComicStoryboard, undefined, client);
            if (!updatedRevision) throw new ComicFailure('changed');
            await client.query("UPDATE study_comic_jobs SET revision=$2 WHERE id=$1", [id, updatedRevision]);
            await client.query("UPDATE study_comic_tasks SET output=$2 WHERE job_id=$1 AND stage='storyboard'", [id, draft]);
          }
          const skippedImage = stage === 'image' ? page : 0;
          await client.query(`INSERT INTO study_comic_tasks(id,job_id,stage,page,status,image,output,checkpoint,composed,art_review)
            SELECT gen_random_uuid(),$1,'image',page,'done',image,output,TRUE,composed,art_review
            FROM study_comic_tasks t
            WHERE t.job_id=$2 AND t.stage='image' AND page<>$3 AND t.status='done' AND t.image IS NOT NULL ORDER BY page`,
          [id, from, skippedImage]);
          const copied = await client.query<{ page: number }>(`INSERT INTO study_comic_tasks(id,job_id,stage,page,status,image,output,checkpoint,composed)
            SELECT gen_random_uuid(),$1,'lettering',image.page,
              CASE WHEN lettering.status='done' AND image.page<>$3 THEN 'done' ELSE 'queued' END,
              CASE WHEN lettering.status='done' AND image.page<>$3 THEN lettering.image END,
              CASE WHEN lettering.status='done' AND image.page<>$3 THEN lettering.output END,
              coalesce(lettering.status='done' AND image.page<>$3,FALSE), coalesce(lettering.composed AND image.page<>$3,FALSE)
            FROM study_comic_tasks image
            LEFT JOIN study_comic_tasks lettering ON lettering.job_id=$2 AND lettering.stage='lettering' AND lettering.page=image.page
            WHERE image.job_id=$1 AND image.stage='image' AND (lettering.id IS NOT NULL OR image.page=$3)
            ORDER BY image.page RETURNING page`, [id, from, stage === 'lettering' ? page : 0]);
          if (stage === 'lettering' && !copied.rows.some((row) => row.page === page)) throw new ComicFailure('image');
          await client.query(`INSERT INTO study_comic_tasks(id,job_id,stage,page,status)
            SELECT gen_random_uuid(),$1,'image',page,'queued' FROM generate_series(1,$2::int) page
            ON CONFLICT (job_id,stage,page) DO NOTHING`, [id, total]);
        } else if (value === undefined) {
          await newTask(client, id, stage);
        } else {
          if (!saved[stage]) throw new ComicFailure('script');
          const output = validateComicStage(stage, previous.section, settings, saved, value);
          await client.query("INSERT INTO study_comic_tasks(id,job_id,stage,page,status,output,checkpoint) VALUES ($1,$2,$3,0,'done',$4,TRUE)",
            [randomUUID(), id, stage, output]);
          await nextAfter(client, { ...previous, id }, stage, output);
        }
        await refresh(client, id);
        return (await readJob(client, id))!;
      });
    },

    async cancel(taskId: string, wholeJob = false) {
      const client = await db.connect();
      try {
        return await transaction(client, async () => {
          const target = wholeJob ? taskId : (await client.query<{ job_id: string }>("SELECT job_id FROM study_comic_tasks WHERE id=$1", [taskId])).rows[0]?.job_id;
          if (!target || !await lockedJob(client, target)) return null;
          const { rows } = await client.query<{ id: string; slot: number | null }>(`WITH selected AS (
              SELECT id,slot FROM study_comic_tasks WHERE job_id=$1 AND ${waiting} AND ($2::uuid IS NULL OR id=$2) FOR UPDATE
            ) UPDATE study_comic_tasks t SET status='cancelled', slot=NULL FROM selected s WHERE t.id=s.id RETURNING s.id,s.slot`,
          [target, wholeJob ? null : taskId]);
          if (!rows.length) return null;
          await refresh(client, target);
          return { job: (await readJob(client, target))!, tasks: rows };
        });
      } finally { client.release(); }
    },

    async resume(book: ComicBook, id: string, snapshot: { hash: string; version: string } | null, taskId: string | null = null) {
      return withBook(book, async (client) => {
        if (await latestId(client, book) !== id) throw new ComicFailure('changed');
        const job = await lockedJob(client, id);
        if (!job || (snapshot ? job.source !== snapshot.hash || job.version !== snapshot.version : job.version !== SAVED_COMIC_DRAFT_VERSION) ||
            await currentRevision(client, book) !== job.revision) throw new ComicFailure('changed');
        const updated = await client.query(`UPDATE study_comic_tasks SET status='queued', error=NULL, slot=NULL, queue_order=DEFAULT,
          art_review=CASE WHEN art_review->>'round'='2' AND (art_review->'review'->>'action'='missing' OR art_review->'review'->>'prop'='missing') THEN NULL ELSE art_review END
          WHERE job_id=$1 AND ${terminalRetry} AND ($2::uuid IS NULL OR id=$2)`, [id, taskId]);
        if (!updated.rowCount) throw new ComicFailure('changed');
        await refresh(client, id);
        return (await readJob(client, id))!;
      });
    },

    async taskResult(id: string) {
      const { rows } = await db.query<{ stage: ComicTaskStage; output: unknown; panel: ComicStoryboard['panels'][number] | null;
        characters: ComicStoryboard['characters'] | null; composed: boolean }>(`SELECT t.stage,t.output,t.composed,
        draft.output->'panels'->(t.page-1) AS panel, draft.output->'characters' AS characters
        FROM study_comic_tasks t LEFT JOIN study_comic_tasks draft ON t.stage='lettering'
          AND draft.job_id=t.job_id AND draft.stage='storyboard' AND draft.page=0 AND draft.status='done'
        WHERE t.id=$1 AND t.status='done'`, [id]);
      const row = rows[0];
      if (!row || row.stage === 'image') return null;
      if (row.stage === 'lettering') {
        if (!row.panel) return null;
        return { stage: row.stage, panel: { ...row.panel, balloons: row.output ?? undefined, composedLettering: row.composed },
          characters: row.characters ?? [] };
      }
      const value = displayArtifacts({ [row.stage]: row.output })[row.stage];
      return value == null ? null : { stage: row.stage, value };
    },

    async taskArt(id: string) {
      const { rows } = await db.query<{ image: Buffer | null }>(`SELECT coalesce(t.image, original.image) AS image
        FROM study_comic_tasks t LEFT JOIN study_comic_tasks original ON t.stage='lettering'
          AND original.job_id=t.job_id AND original.stage='image' AND original.page=t.page AND original.status='done'
        WHERE t.id=$1 AND t.stage IN ('image','lettering') AND t.status='done'`, [id]);
      return rows[0]?.image ?? null;
    },

    async taskBook(id: string) {
      const { rows } = await db.query<ComicBook & { jobId: string }>(`SELECT j.folder,j.filename,j.section_key AS key,j.id AS "jobId"
        FROM study_comic_tasks t JOIN study_comic_jobs j ON j.id=t.job_id WHERE t.id=$1`, [id]);
      return rows[0] ?? null;
    },

    async run(queue: ComicQueue, slot: number, handle: (task: ComicClaim, client: PoolClient) => Promise<void>): Promise<'busy' | 'idle' | 'worked'> {
      const client = await db.connect();
      let locked = false;
      let reusable = true;
      const disconnect = () => { reusable = false; };
      client.on('error', disconnect);
      try {
        const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [51933200 + slot]);
        locked = rows[0].locked;
        if (!locked) return 'busy';
        await transaction(client, async () => {
          const orphan = await client.query<{ job_id: string }>("SELECT job_id FROM study_comic_tasks WHERE slot=$1 AND status='running'", [slot]);
          for (const { job_id } of orphan.rows) {
            if (!await lockedJob(client, job_id)) continue;
            await client.query(`UPDATE study_comic_tasks SET slot=NULL,status=$2,error=$3 WHERE slot=$1 AND status='running' AND job_id=$4`,
              [slot, queue === 'image' ? 'failed' : 'queued', queue === 'image' ? 'image' : null, job_id]);
            await refresh(client, job_id);
          }
        });
        const { rows: pending } = await client.query<Omit<ComicClaim, 'book'> & { folder: string; filename: string; key: string }>(
          `WITH picked AS (
            SELECT id FROM study_comic_tasks WHERE status='queued' AND ${taskQueue(queue)}
            ORDER BY queue_order LIMIT 1 FOR UPDATE SKIP LOCKED
          ), taken AS (
            UPDATE study_comic_tasks t SET status='running', slot=$1 FROM picked p WHERE t.id=p.id
            RETURNING t.id,t.job_id,t.stage,t.page,t.slot,t.queue_order
          ) SELECT t.id,t.job_id AS "jobId",t.stage,t.page,t.slot,t.queue_order AS attempt,j.folder,j.filename,j.section_key AS key,
            j.section,j.version,j.source,j.revision,j.language,j.settings
          FROM taken t JOIN study_comic_jobs j ON j.id=t.job_id`, [slot]);
        const row = pending[0];
        if (!row) return 'idle';
        const { folder, filename, key, ...task } = row;
        await handle({ ...task, book: { folder, filename, key } }, client);
        return 'worked';
      } catch (error) {
        reusable = false;
        throw error;
      } finally {
        try {
          if (locked && reusable) await client.query('SELECT pg_advisory_unlock($1)', [51933200 + slot]);
        } catch { reusable = false; }
        client.removeListener('error', disconnect);
        client.release(!reusable);
      }
    },

    async isRunning({ id, slot }: ComicClaim) {
      const result = await db.query("SELECT 1 FROM study_comic_tasks WHERE id=$1 AND status='running' AND slot=$2", [id, slot]);
      return Boolean(result.rowCount);
    },

    finishLlm(client: PoolClient, task: ComicClaim, stage: ComicLlmStage, output: unknown) {
      return transaction(client, async () => {
        const job = await lockedJob(client, task.jobId);
        if (!job) return;
        const update = await client.query("UPDATE study_comic_tasks SET status='done',slot=NULL,output=$2 WHERE id=$1 AND status='running' AND slot=$3",
          [task.id, output, task.slot]);
        if (!update.rowCount) return;
        await nextAfter(client, job, stage, output);
        await refresh(client, job.id);
      });
    },

    imageForLettering: async (client: Pool | PoolClient, jobId: string, page: number) => {
      const { rows } = await client.query<{ image: Buffer | null; composed: boolean; speakers: Record<string, number> | null; balloons: LetteredArt['balloons'] | null }>(
        `SELECT image.image, image.composed, image.art_review->'review'->'speakers' AS speakers, coalesce(lettering.output,image.output) AS balloons
        FROM study_comic_tasks image LEFT JOIN study_comic_tasks lettering
          ON lettering.job_id=image.job_id AND lettering.page=image.page AND lettering.stage='lettering'
        WHERE image.job_id=$1 AND image.stage='image' AND image.page=$2 AND image.status='done'`, [jobId, page]);
      return rows[0] ?? null;
    },

    async artCandidate(client: PoolClient, task: ComicClaim): Promise<ArtCandidate | null> {
      const { rows: [row] } = await client.query<{ image: Buffer; state: Omit<ArtCandidate, 'image'> }>(
        "SELECT image, art_review AS state FROM study_comic_tasks WHERE id=$1 AND status='running' AND slot=$2 AND queue_order=$3 AND art_review IS NOT NULL",
        [task.id, task.slot, task.attempt]);
      return row ? { ...row.state, image: row.image } : null;
    },
    async saveArtCandidate(client: PoolClient, task: ComicClaim, candidate: ArtCandidate) {
      const { image, ...state } = candidate;
      const updated = await client.query(`UPDATE study_comic_tasks SET image=$2,art_review=$3
        WHERE id=$1 AND status='running' AND slot=$4 AND queue_order=$5`,
      [task.id, image, JSON.stringify(state), task.slot, task.attempt]);
      if (!updated.rowCount) throw new ComicFailure('changed');
    },

    finishImage(client: PoolClient, task: ComicClaim, image: Buffer) {
      return transaction(client, async () => {
        const job = await lockedJob(client, task.jobId);
        if (!job) return;
        const updated = await client.query("UPDATE study_comic_tasks SET status='done',slot=NULL,image=$2,composed=TRUE WHERE id=$1 AND status='running' AND slot=$3",
          [task.id, image, task.slot]);
        if (!updated.rowCount) return;
        await newTask(client, task.jobId, 'lettering', task.page);
        await refresh(client, job.id);
      });
    },

    finishLettering(client: PoolClient, task: ComicClaim, draft: ComicStoryboard, art: LetteredArt) {
      return transaction(client, async () => {
        const job = await lockedJob(client, task.jobId);
        if (!job) return;
        const updated = await client.query("UPDATE study_comic_tasks SET status='done',slot=NULL,image=$2,output=$4,composed=$5 WHERE id=$1 AND status='running' AND slot=$3",
          [task.id, art.image, task.slot, JSON.stringify(art.balloons), Boolean(art.composed)]);
        if (!updated.rowCount) return;
        await publishIfReady(client, job, draft);
      });
    },

    setLettering(book: ComicBook, id: string, revision: string, page: number, draft: ComicStoryboard, art: LetteredArt) {
      return withBook(book, async (client) => {
        if (await latestId(client, book) !== id) throw new ComicFailure('changed');
        const job = await lockedJob(client, id);
        if (!job || job.revision !== revision || await currentRevision(client, book) !== revision) throw new ComicFailure('changed');
        const { rows } = await client.query<{ id: string; slot: number | null }>(`SELECT id,slot FROM study_comic_tasks
          WHERE job_id=$1 AND stage='lettering' AND page=$2 FOR UPDATE`, [id, page]);
        const task = rows[0];
        if (!task) throw new ComicFailure('changed');
        await client.query("UPDATE study_comic_tasks SET status='done',slot=NULL,error=NULL,image=$2,output=$3,composed=$4 WHERE id=$1",
          [task.id, art.image, JSON.stringify(art.balloons), Boolean(art.composed)]);
        await publishIfReady(client, job, draft);
        return task;
      });
    },

    fail(client: PoolClient, task: ComicClaim, error: ComicError) {
      return transaction(client, async () => {
        const job = await lockedJob(client, task.jobId);
        if (!job) return;
        await client.query("UPDATE study_comic_tasks SET status='failed',error=$2,slot=NULL WHERE id=$1 AND status='running' AND slot=$3",
          [task.id, error, task.slot]);
        await refresh(client, job.id);
      });
    },

    async clearHistory({ folder, filename, key }: ComicBook, client: PoolClient) {
      await client.query(`DELETE FROM study_comic_jobs WHERE folder=$1 AND filename=$2 AND section_key=$3 AND NOT (${active})`, [folder, filename, key]);
    },
  };
}
