import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { INTERACTIVE_TASK_PRIORITY } from '../tasks/taskProtocol.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { THUMBNAIL_TASK_SCRIPT_URL } from '../thumbnails/thumbnailTask.js';
import { THUMBNAIL_FORMAT_VERSION, THUMBNAIL_JPEG_QUALITY, THUMBNAIL_WIDTH } from '../thumbnails/thumbnailStore.js';
import type { ThumbnailTaskPayload, ThumbnailTaskResult } from '../thumbnails/thumbnailTask.worker.js';
import type { DriveBookKey } from './bookDetails.js';
import { DriveRouteError, type IndexedDriveEntry } from './drive.js';

const taskType = 'free-drive-thumbnail';
const accessLifetimeMs = 5 * 60 * 1000;
const revision = (file: IndexedDriveEntry) => JSON.stringify([file.modifiedAt, file.size]);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type Job = { book: DriveBookKey; stamp: string; target: string };
const accessKey = (job: Job) => job.target + ':' + job.book.mountId;

export interface FreeDriveCoverOptions {
  scheduler: TaskSchedulerPort;
  root: string;
}

export function createDriveCovers({ scheduler, root }: FreeDriveCoverOptions,
  prepare: (book: DriveBookKey) => Promise<{ file: IndexedDriveEntry; source: ThumbnailTaskPayload['source'] }>) {
  const failures = new Map<string, number>();
  const checkedUntil = new Map<string, number>();
  async function check(job: Job) {
    const { file, source } = await prepare(job.book);
    if (revision(file) !== job.stamp) throw new DriveRouteError(409);
    if (checkedUntil.size >= 512) checkedUntil.delete(checkedUntil.keys().next().value!);
    checkedUntil.set(accessKey(job), Date.now() + accessLifetimeMs);
    return source;
  }
  scheduler.register<Job, ThumbnailTaskResult>({
    type: taskType, script: THUMBNAIL_TASK_SCRIPT_URL, timeoutMs: 45000, preservePending: true,
    async plan() { return []; },
    async prepare({ payload }) {
      return { source: await check(payload), outputPath: payload.target,
        width: THUMBNAIL_WIDTH, quality: THUMBNAIL_JPEG_QUALITY } satisfies ThumbnailTaskPayload;
    },
    async onSettled({ payload: { target } }, outcome) {
      if (!outcome.ok) {
        if (failures.size >= 512) failures.delete(failures.keys().next().value!);
        failures.set(target, Date.now());
        return;
      }
      failures.delete(target);
      const folder = path.dirname(target);
      for (const name of await fs.readdir(folder)) {
        if (name !== path.basename(target) && /^[0-9a-f]{64}\.v\d+\.jpg(?:\.\d+-\d+\.tmp)?$/.test(name)) {
          await fs.rm(path.join(folder, name), { force: true });
        }
      }
    },
  });
  return async (book: DriveBookKey, file: IndexedDriveEntry) => {
    const key = hash(JSON.stringify([book.folder, book.filename]));
    const stamp = revision(file);
    const target = path.join(root, key, hash(stamp) + '.v' + THUMBNAIL_FORMAT_VERSION + '.jpg');
    const payload = { book, stamp, target };
    try {
      const jpeg = await fs.readFile(target);
      if ((checkedUntil.get(accessKey(payload)) ?? 0) <= Date.now()) await check(payload);
      return { status: 200, jpeg } as const;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (Date.now() - (failures.get(target) ?? 0) < 30_000) return { status: 503 } as const;
    const result = scheduler.submit(taskType, { key, payload, priority: INTERACTIVE_TASK_PRIORITY });
    return { status: result === 'unknown-type' ? 503 : 202 } as const;
  };
}
