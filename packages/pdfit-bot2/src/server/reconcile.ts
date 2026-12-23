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

export function trackPendingJob(state: RunState, command: Bot2Command, data: unknown, issuedAt: number) {
  const job = isRecord(data) && isRecord(data.job) ? data.job : data;
  const id = isRecord(job) && typeof job.id === 'string' ? job.id : undefined;
  if (command.action === 'ocr.scan_document' && id) state.pendingJobs.push({ stepId: command.id, kind: 'ocr', id, book: targetBook(command, state.context), issuedAt });
  if ((command.action === 'study.comic_generate' || command.action === 'study.retry_job') && id) state.pendingJobs.push({ stepId: command.id, kind: 'study', id, issuedAt });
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
    if (item.kind === 'ocr' && command.action === 'ocr.status' && sameBook(targetBook(command, state.context), item.book) && isRecord(data) && isRecord(data.job) && data.job.id === item.id) {
      if (data.job.status === 'completed') final = 'done';
      if (data.job.status === 'failed' || data.job.status === 'cancelled') final = 'failed';
    } else if (item.kind === 'study' && (command.action === 'study.jobs' || command.action === 'study.comic_status')) {
      const jobs = Array.isArray(data) ? data : isRecord(data) && isRecord(data.job) ? [data.job] : [];
      const job = jobs.find(row => isRecord(row) && row.id === item.id);
      if (isRecord(job)) {
        if (job.phase === 'done' && job.running === false) final = 'done';
        if (job.phase === 'failed' || job.phase === 'cancelled') final = 'failed';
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
        if (generation.status === 'succeeded') final = 'done';
        if (generation.status === 'failed' || generation.status === 'cancelled') final = 'failed';
      }
    } else if (item.kind === 'batch' && command.action === 'study.batch_status' && isRecord(data) && isRecord(data.batch) && data.batch.id === item.id) {
      const status = data.batch.status;
      if (status === 'done' || status === item.desiredStatus) final = 'done';
      if (status === 'attention' && !item.desiredStatus) final = 'failed';
    }
    if (!final) continue;
    const step = state.turn.steps.find(step => step.id === item.stepId && step.status === 'pending');
    if (step) {
      step.status = final;
      step.message = `Job ${item.id} confirmed ${final} by a status check.`;
    }
  }
  state.pendingJobs = state.pendingJobs.filter(item => state.turn.steps.some(step => step.id === item.stepId && step.status === 'pending'));
}

export function recordAttempt(state: RunState, stepId: string, action: string, args: unknown) {
  // Canonical order avoids treating two identical argument objects as different retries.
  const key = JSON.stringify({ action, args, book: state.context.book, revision: state.context.revision }, (_key, value: unknown) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  state.attemptKeys[stepId] = createHash('sha256').update(key).digest('hex');
}

export function reconcileRetry(state: RunState, successfulStepId: string) {
  const key = state.attemptKeys[successfulStepId];
  if (!key) return;
  for (const step of state.turn.steps) {
    if (step.status === 'failed' && state.attemptKeys[step.id] === key && !state.recoveredSteps.includes(step.id)) {
      state.recoveredSteps.push(step.id);
      step.message = `${step.message ?? 'The attempt failed.'} A subsequent identical operation succeeded.`;
    }
  }
}

export function unfinished(state: RunState) {
  return state.turn.steps.some(step => step.status === 'unknown' || step.status === 'pending' || step.status === 'running' ||
    step.status === 'failed' && !state.recoveredSteps.includes(step.id));
}
