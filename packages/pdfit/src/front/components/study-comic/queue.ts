import { scheduleVisiblePoll } from '../../model/visiblePoll.js';
import { STUDY_COMIC_PATH, type ComicJob, type ComicTask } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

const url = `${STUDY_COMIC_PATH}/tasks`;
const isActive = (task: ComicTask) => task.status === 'queued' || task.status === 'running';

export class StudyComicQueue extends Emitter {
  open = false;
  readonly tasks = new Map<string, ComicTask>();
  readonly pending = new Set<string>();
  readonly errors = new Map<string, 'cancel' | 'retry'>();
  #reviewJob?: string;
  #jobs = new Set<string>();
  #refresh?: () => void;
  #version = 0;

  admit(job: ComicJob) {
    this.#jobs.add(job.id);
    this.open = true;
    this.#refresh?.();
    this.emit();
  }

  review(job: ComicJob) {
    this.#reviewJob = job.id;
    this.admit(job);
  }

  close = () => {
    this.#reviewJob = undefined;
    this.open = false;
    this.emit();
  };

  watch = () => {
    const controller = new AbortController();
    let cancelPoll: (() => void) | undefined;
    let polling = false;
    const refresh = async () => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      cancelPoll?.();
      const version = this.#version;
      try {
        const tracked = [...this.#jobs];
        const chunks = [];
        for (let start = 0; start < Math.max(1, tracked.length); start += 100) {
          const query = new URLSearchParams();
          const ids = tracked.slice(start, start + 100);
          if (ids.length) query.set('ids', ids.join(','));
          if (this.#reviewJob && ids.includes(this.#reviewJob)) query.set('review', this.#reviewJob);
          if (start === 0) query.set('active', '1');
          chunks.push(fetch(`${url}?${query}`, { signal: controller.signal }).then(async (response) => {
            if (!response.ok) throw new Error();
            return await response.json() as ComicTask[];
          }));
        }
        const rows = (await Promise.all(chunks)).flat();
        if (controller.signal.aborted || version !== this.#version) return;
        // A poll may include the same task in multiple job chunks. Preserve
        // references for unchanged rows and respect changes in display order.
        const next = new Map<string, ComicTask>();
        for (const task of rows) {
          this.#jobs.add(task.jobId);
          const previous = this.tasks.get(task.id);
          next.set(task.id, previous && JSON.stringify(previous) === JSON.stringify(task) ? previous : task);
        }
        const before = this.tasks.values();
        if (next.size === this.tasks.size && [...next.values()].every(task => before.next().value === task)) return;
        this.tasks.clear();
        for (const [id, task] of next) this.tasks.set(id, task);
        this.emit();
      } catch { /* Keep the previous queue visible while disconnected. */ }
      finally {
        polling = false;
        if (!controller.signal.aborted) cancelPoll = scheduleVisiblePoll(refresh, 1000);
      }
    };
    this.#refresh = () => void refresh();
    this.#refresh();
    return () => {
      this.#refresh = undefined;
      controller.abort();
      cancelPoll?.();
    };
  };

  async change(task: ComicTask, action: 'cancel' | 'retry') {
    if (this.pending.has(task.id) || (action === 'cancel' ? !isActive(task) : !task.canRetry)) return;
    this.pending.add(task.id);
    this.errors.delete(task.id);
    this.emit();
    try {
      const response = await fetch(`${url}/${task.id}${action === 'retry' ? '/retry' : ''}`, {
        method: action === 'retry' ? 'POST' : 'DELETE',
      });
      if (!response.ok) {
        if (action === 'cancel' && response.status === 409) return;
        throw new Error();
      }
      this.#version++;
      if (action === 'retry') {
        const job = await response.json() as ComicJob;
        this.#jobs.add(job.id);
        if (this.#reviewJob === task.jobId) this.#reviewJob = job.id;
      } else {
        this.tasks.set(task.id, { ...task, status: 'cancelled', error: null, canRetry: true });
      }
    } catch {
      this.errors.set(task.id, action);
    } finally {
      this.pending.delete(task.id);
      this.#refresh?.();
      this.emit();
    }
  }
}

export const studyComicQueue = new StudyComicQueue();
