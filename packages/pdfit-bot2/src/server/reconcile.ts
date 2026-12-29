import { createHash } from 'node:crypto';
import { isRecord, type Bot2Command, type Bot2Context } from '../common/protocol/bot2/index.js';
import type { RunState } from './types.js';

function targetBook(command: Bot2Command, context: Bot2Context): Bot2Context['book'] {
  const { folder, filename, driveFileId } = command.args;
  if (typeof folder === 'string' && typeof filename === 'string') return { folder, filename, ...(typeof driveFileId === 'string' && { driveFileId }) };
  return context.book;
}

function sameBook(left: Bot2Context['book'], right: Bot2Context['book']) {
  return left?.folder === right?.folder && left?.filename === right?.filename && left?.driveFileId === right?.driveFileId;
}

function accountIds(data: unknown) {
  return isRecord(data) && Array.isArray(data.accounts)
    ? data.accounts.flatMap(row => isRecord(row) && typeof row.id === 'string' ? [row.id] : []) : [];
}

export function trackPendingJob(state: RunState, command: Bot2Command, data: unknown, issuedAt: number) {
  const job = isRecord(data) && isRecord(data.job) ? data.job : data;
  const id = isRecord(job) && typeof job.id === 'string' ? job.id : undefined;
  const stepId = command.id;
  if (command.action === 'bookstore.find') state.pendingJobs.push({ stepId, kind: 'bookstore', id: stepId, book: targetBook(command, state.context), issuedAt });
  if (command.action === 'drive.connect') state.pendingJobs.push({ stepId, kind: 'drive', id: stepId, accounts: accountIds(data), issuedAt });
  if (command.action === 'ocr.cancel_scan' && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId, kind: 'ocr', id: command.args.id, desiredStatus: 'cancelled', book: targetBook(command, state.context), issuedAt });
  }
  if (command.action === 'study.cancel_job' && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId, kind: 'study', id: command.args.id, desiredStatus: 'cancelled', issuedAt });
  }
  if (command.action === 'study.education_cancel' && typeof command.args.jobId === 'string' && typeof command.args.id === 'string') {
    state.pendingJobs.push({ stepId, kind: 'education', id: command.args.jobId, targetId: command.args.id, desiredStatus: 'cancelled', issuedAt });
  }
  if (command.action === 'ocr.scan_document' && id) state.pendingJobs.push({ stepId: command.id, kind: 'ocr', id, book: targetBook(command, state.context), issuedAt });
  if ((command.action === 'study.comic_generate' || command.action === 'study.pipeline_rework' || command.action === 'study.retry_job') && id) state.pendingJobs.push({ stepId: command.id, kind: 'study', id, issuedAt });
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

export function reconcileJob(state: RunState, command: Bot2Command, data: unknown) {
  for (const item of state.pendingJobs) {
    let final: 'done' | 'failed' | undefined;
    const terminal = (status: unknown, success: string) => {
      if (status === 'cancelled') return item.desiredStatus === 'cancelled' ? 'done' : 'failed';
      if (status === success) return item.desiredStatus === 'cancelled' ? 'failed' : 'done';
      return status === 'failed' ? 'failed' : undefined;
    };
    if (item.kind === 'bookstore' && command.action === 'bookstore.read' && sameBook(targetBook(command, state.context), item.book)
        && isRecord(data) && data.polling === false) {
      final = data.error || data.status === 'failed' ? 'failed' : 'done';
    } else if (item.kind === 'drive' && command.action === 'drive.connection_state' && isRecord(data) && data.waiting === false && !data.busy) {
      final = !data.error && accountIds(data).some(id => !item.accounts?.includes(id)) ? 'done' : 'failed';
    } else if (item.kind === 'ocr' && command.action === 'ocr.status' && sameBook(targetBook(command, state.context), item.book) && isRecord(data) && isRecord(data.job) && data.job.id === item.id) {
      final = terminal(data.job.status, 'completed');
    } else if (item.kind === 'study' && (command.action === 'study.jobs' || command.action === 'study.comic_status')) {
      const jobs = Array.isArray(data) ? data : isRecord(data) && isRecord(data.job) ? [data.job] : [];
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

export function attemptKey(state: RunState, action: string, args: unknown) {
  // Canonical order avoids treating two identical argument objects as different retries.
  const key = JSON.stringify({ action, args, book: state.context.book, revision: state.context.revision }, (_key, value: unknown) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash('sha256').update(key).digest('hex');
}

export function recordAttempt(state: RunState, stepId: string, action: string, args: unknown) {
  state.attemptKeys[stepId] = attemptKey(state, action, args);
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

export function unfinished(state: RunState) {
  return state.turn.steps.some(step => step.status === 'unknown' || step.status === 'pending' || step.status === 'running' ||
    step.status === 'failed' && !state.recoveredSteps.includes(step.id));
}
