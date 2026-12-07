import { STUDY_COMIC_PATH, type ComicJob } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

const url = `${STUDY_COMIC_PATH}/jobs`;
export const activeComicJob = (job?: ComicJob) => job?.phase === 'script' || job?.phase === 'images';

export class StudyComicQueue extends Emitter {
  open = false;
  readonly jobs = new Map<string, ComicJob>();
  readonly cancelling = new Set<string>();
  readonly cancelErrors = new Set<string>();

  // A lookup can report a job already started in another tab. It does not open the popup.
  observe(job: ComicJob) {
    const previous = this.jobs.get(job.id);
    if (previous && !activeComicJob(previous)) return;
    this.jobs.set(job.id, job);
    this.emit();
  }

  admit(job: ComicJob) {
    this.open = true;
    this.observe(job);
    this.emit();
  }

  close = () => {
    this.open = false;
    this.emit();
  };

  watch = () => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const active = [...this.jobs.values()].filter(activeComicJob).map(({ id }) => id);
        for (let start = 0; start < Math.max(1, active.length); start += 100) {
          const ids = active.slice(start, start + 100);
          const query = new URLSearchParams();
          if (ids.length) query.set('ids', ids.join(','));
          if (start === 0) query.set('active', '1');
          const response = await fetch(`${url}?${query}`, { signal: controller.signal });
          if (!response.ok) continue;
          const jobs = await response.json() as ComicJob[];
          if (controller.signal.aborted) return;
          for (const job of jobs) this.observe(job);
        }
      } catch {
        // A brief connection loss must not dismiss the popup or alter job state.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 1200);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  };

  async cancel(id: string) {
    if (!activeComicJob(this.jobs.get(id)) || this.cancelling.has(id)) return;
    this.cancelling.add(id);
    this.cancelErrors.delete(id);
    this.emit();
    try {
      const response = await fetch(`${url}/${id}`, { method: 'DELETE' });
      if (!response.ok) {
        // The job may have finished while the user was clicking.
        const latest = await fetch(`${url}?ids=${id}`);
        if (!latest.ok) throw new Error();
        const [job] = await latest.json() as ComicJob[];
        if (!job || activeComicJob(job)) throw new Error();
        this.observe(job);
        return;
      }
      this.observe(await response.json() as ComicJob);
    } catch {
      this.cancelErrors.add(id);
    } finally {
      this.cancelling.delete(id);
      this.emit();
    }
  }
}

export const studyComicQueue = new StudyComicQueue();
