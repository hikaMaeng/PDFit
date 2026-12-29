import { createHash } from 'node:crypto';
import { isRecord, type LibrarianBook, type LibrarianCommand } from '../common/protocol/librarian/index.js';
import type { RunState } from './types.js';

function targetBook(command: LibrarianCommand): LibrarianBook | undefined {
  const { folder, filename, driveFileId } = command.args;
  if (typeof folder !== 'string' || typeof filename !== 'string') return undefined;
  return { folder, filename, ...(typeof driveFileId === 'string' && { driveFileId }) };
}

function sameBook(left: LibrarianBook | undefined, right: LibrarianBook | undefined) {
  return left?.folder === right?.folder && left?.filename === right?.filename && left?.driveFileId === right?.driveFileId;
}

function accountIds(data: unknown) {
  return isRecord(data) && Array.isArray(data.accounts)
    ? data.accounts.flatMap(row => isRecord(row) && typeof row.id === 'string' ? [row.id] : []) : [];
}

export function trackPendingJob(state: RunState, command: LibrarianCommand, data: unknown, issuedAt: number) {
  const job = isRecord(data) && isRecord(data.job) ? data.job : data;
  const id = isRecord(job) && typeof job.id === 'string' ? job.id : undefined;
  const stepId = command.id;
  if (command.action === 'bookstore.find') state.pendingJobs.push({ stepId, kind: 'bookstore', id: stepId, book: targetBook(command), issuedAt });
  if (command.action === 'drive.connect') state.pendingJobs.push({ stepId, kind: 'drive', id: stepId, accounts: accountIds(data), issuedAt });
  if (command.action === 'ocr.cancel_scan' && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId, kind: 'ocr', id: command.args.id, desiredStatus: 'cancelled', book: targetBook(command), issuedAt });
  }
  if (command.action === 'study.cancel_job' && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId, kind: 'study', id: command.args.id, desiredStatus: 'cancelled', issuedAt });
  }
  if (command.action === 'study.education_cancel' && typeof command.args.jobId === 'string' && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId, kind: 'education', id: command.args.jobId, targetId: command.args.id, desiredStatus: 'cancelled', issuedAt });
  }
  if (command.action === 'ocr.scan_document' && id) state.pendingJobs.push({ stepId: command.id, kind: 'ocr', id, book: targetBook(command), issuedAt });
  if (command.action === 'study.retry_job' && id) state.pendingJobs.push({ stepId: command.id, kind: 'study', id, issuedAt });
  if (command.action === 'clips.retry_ocr' && typeof command.args.id === 'string') state.pendingJobs.push({ stepId: command.id, kind: 'clip', id: command.args.id, issuedAt });
  if (['study.education_generate', 'study.education_retry'].includes(command.action) && id && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId: command.id, kind: 'education', id, targetId: command.args.id, issuedAt });
  }
  if (command.action.startsWith('study.batch_') && isRecord(data) && isRecord(data.batch) && typeof data.batch.id === 'string') {
    const desiredStatus = command.action === 'study.batch_control' && command.args.action === 'pause' ? 'paused'
      : command.action === 'study.batch_control' && command.args.action === 'resume' ? 'running' : undefined;
    state.pendingJobs.push({ stepId: command.id, kind: 'batch', id: data.batch.id, desiredStatus, issuedAt });
  }
}

export function reconcileJob(state: RunState, command: LibrarianCommand, data: unknown) {
  for (const item of state.pendingJobs) {
    let final: 'done' | 'failed' | undefined;
    const terminal = (status: unknown, success: string) => {
      if (status === 'cancelled') return item.desiredStatus === 'cancelled' ? 'done' : 'failed';
      if (status === success) return item.desiredStatus === 'cancelled' ? 'failed' : 'done';
      return status === 'failed' ? 'failed' : undefined;
    };
    if (item.kind === 'bookstore' && command.action === 'bookstore.read' && sameBook(targetBook(command), item.book)
        && isRecord(data) && data.polling === false) {
      final = data.error || data.status === 'failed' ? 'failed' : 'done';
    } else if (item.kind === 'drive' && command.action === 'drive.connection_state' && isRecord(data) && data.waiting === false && !data.busy) {
      final = !data.error && accountIds(data).some(id => !item.accounts?.includes(id)) ? 'done' : 'failed';
    } else if (item.kind === 'ocr' && command.action === 'ocr.status' && sameBook(targetBook(command), item.book) && isRecord(data) && isRecord(data.job) && data.job.id === item.id) {
      final = terminal(data.job.status, 'completed');
    } else if (item.kind === 'study' && command.action === 'study.jobs') {
      const jobs = Array.isArray(data) ? data : [];
      const job = jobs.find(row => isRecord(row) && row.id === item.id);
      if (isRecord(job)) {
        if (job.phase !== 'done' || job.running === false) final = terminal(job.phase, 'done');
      }
    } else if (item.kind === 'clip' && command.action === 'clips.list') {
      const clips = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.bookmarks) ? data.bookmarks : [];
      const clip = clips.find(row => isRecord(row) && row.id === item.id);
      if (isRecord(clip) && isRecord(clip.ocr) && typeof clip.ocr.updatedAt === 'string' && Date.parse(clip.ocr.updatedAt) >= item.issuedAt) {
        if (clip.ocr.status === 'done') final = 'done';
        if (clip.ocr.status === 'failed' || clip.ocr.status === 'unavailable') final = 'failed';
      }
    } else if (item.kind === 'education' && command.action === 'study.education_generation' && command.args.id === item.targetId) {
      const generation = isRecord(data) && isRecord(data.generation) ? data.generation : data;
      if (isRecord(generation) && generation.id === item.id) {
        final = terminal(generation.status, 'succeeded');
      }
    } else if (item.kind === 'batch' && command.action === 'study.batch_status' && isRecord(data) && isRecord(data.batch) && data.batch.id === item.id) {
      const status = data.batch.status;
      if (item.desiredStatus && status === item.desiredStatus) final = 'done';
      if (status === 'done') final = item.desiredStatus === 'paused' ? 'failed' : 'done';
      if (status === 'attention' || status === 'failed' || status === 'cancelled') final = 'failed';
    }
    if (!final) continue;
    const step = state.turn.steps.find(step => step.id === item.stepId && step.status === 'pending');
    if (step) {
      step.status = final;
      if (final === 'done') reconcileRetry(state, step.id);
      step.message = `Job ${item.id} confirmed ${final} by a status check.`;
    }
  }
  state.pendingJobs = state.pendingJobs.filter(item => state.turn.steps.some(step => step.id === item.stepId && step.status === 'pending'));
}

/** Canonical order avoids treating two identical argument objects as different retries. */
export function attemptKey(action: string, args: unknown): string {
  const key = JSON.stringify({ action, args }, (_key, value: unknown) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash('sha256').update(key).digest('hex');
}

export function recordAttempt(state: RunState, stepId: string, action: string, args: unknown) {
  state.attemptKeys[stepId] = attemptKey(action, args);
}

export function reconcileRetry(state: RunState, successfulStepId: string) {
  const key = state.attemptKeys[successfulStepId];
  if (!key) return;
  for (const step of state.turn.steps) {
    if (step.status === 'failed' && state.attemptKeys[step.id] === key && !state.recoveredSteps.includes(step.id)) {
      step.recovered = 'retry';
      state.recoveredSteps.push(step.id);
      step.message = `${step.message ?? 'The attempt failed.'} A subsequent identical operation succeeded.`;
    }
  }
}

/** Four searches for a tool with nothing done in between: no action answers the request. */
export const searchingInCircles = (steps: { action: string }[]) =>
  steps.length >= 4 && steps.slice(-4).every(step => step.action === 'discover_actions');

export function unfinished(state: RunState) {
  return state.turn.steps.some(step => step.status === 'unknown' || step.status === 'pending' || step.status === 'running' ||
    step.status === 'failed' && !state.recoveredSteps.includes(step.id));
}

/** Changes of one book at a time; a second book has to go through the approved bulk change. */
const SINGLE_BOOK_CHANGES = ['tags.add', 'tags.remove', 'library.move_book', 'library.delete_book', 'library.favorite_set'];

/** Why a change must not run now, or undefined. Records the book of an allowed single-book change. */
export function guardChange(state: RunState, command: LibrarianCommand): string | undefined {
  if (command.kind === 'read') return undefined;
  if (state.declinedActions.includes(command.action)) return 'The user declined this change in this request. Do not try it again; say that nothing was changed.';
  if (state.unknownWrites.includes(attemptKey(command.action, command.args))) return 'An identical change has an unknown result. Do not repeat it; check the current state and report.';
  if (!SINGLE_BOOK_CHANGES.includes(command.action)) return undefined;
  const book = targetBook(command);
  if (!book) return undefined;
  const key = JSON.stringify([book.folder, book.filename, book.driveFileId ?? '']);
  if (state.changedBooks.some(other => other !== key)) {
    return 'Another book was already changed one at a time in this request. Change the remaining books together with pdfit_library__bulk_change so that the user can approve the list.';
  }
  if (!state.changedBooks.includes(key)) state.changedBooks.push(key);
  return undefined;
}
