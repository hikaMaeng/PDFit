import test from 'node:test';
import assert from 'node:assert/strict';
import { bot2Tools, invokeBot2Tool, sanitizeData } from '../dist/server/tools.js';
import { trackPendingJob, reconcileJob, recordAttempt, reconcileRetry, unfinished } from '../dist/server/reconcile.js';

const context = { tabId: 'tab', surface: 'viewer', book: { folder: 'folder', filename: 'book.pdf' }, revision: 'one' };
const options = { pool: undefined, complete: async () => ({ content: '', toolCalls: [] }) };
const signal = new AbortController().signal;
const invoke = (name, args, extra = {}, target = context) => invokeBot2Tool(name, args, target, { ...options, ...extra }, signal);

test('browser commands require a real action, allowed surface, and valid argument schema', async () => {
  assert.equal((await invoke('execute_action', { action: 'made.up', args: {} })).status, 'failed');
  assert.equal((await invoke('execute_action', { action: 'viewer.navigate', args: { page: 0 } })).status, 'failed');
  assert.equal((await invoke('execute_action', { action: 'outline.align', args: {} }, {}, { ...context, surface: 'library' })).status, 'failed');
  const result = await invoke('execute_action', { action: 'outline.align', args: {} });
  assert.equal(result.command.action, 'outline.align');
  assert.equal(result.command.kind, 'change');
  const discovered = await invoke('discover_actions', { action: 'outline.align' });
  assert.equal(discovered.result.action.id, 'outline.align');
  assert.ok(discovered.result.action.parameters);
});

test('stable surface tools execute outline and state directly and discovery supplies schemas in one result', async () => {
  const first = bot2Tools(options, context);
  const next = bot2Tools(options, { ...context, page: 42, outline: { entries: [{ title: 'changed' }] } });
  assert.deepEqual(first, next);
  assert.ok(first.some(tool => tool.function.name === 'pdfit_viewer__outline'));
  assert.ok(first.some(tool => tool.function.name === 'pdfit_outline__align'));
  const command = (await invoke('pdfit_viewer__outline', { offset: 213, limit: 10 })).command;
  assert.deepEqual(command.args, { offset: 213, limit: 10 });
  assert.equal((await invoke('pdfit_viewer__outline', { limit: 101 })).status, 'failed');
  assert.equal((await invoke('pdfit_viewer__outline', {}, {}, { ...context, surface: 'library' })).status, 'failed');
  const found = await invoke('discover_actions', { query: '목차 연결' });
  assert.ok(found.result.actions.some(action => action.id === 'outline.align' && action.parameters));
  assert.equal((await invoke('discover_actions', { query: 'nonexistent-unique-query' })).status, 'done');
});

test('quiz and diagram are structured artifacts with validated references and correct choices', async () => {
  const questions = [{ question: '2+2?', choices: ['3', '4'], correctIndex: 1, explanation: 'Two and two make four.' }];
  const quiz = await invoke('create_quiz', { title: 'Arithmetic', questions });
  assert.equal(quiz.artifact.kind, 'quiz');
  assert.deepEqual(quiz.artifact.data.questions, questions);
  assert.equal((await invoke('create_quiz', { title: 'Invalid', questions: [{ ...questions[0], correctIndex: 9 }] })).status, 'failed');
  const nodes = [{ id: 'a', label: 'Start' }, { id: 'b', label: 'End' }];
  const diagram = await invoke('create_diagram', { title: 'Flow', nodes, edges: [{ from: 'a', to: 'b' }] });
  assert.equal(diagram.artifact.kind, 'diagram');
  assert.equal((await invoke('create_diagram', { title: 'Invalid', nodes, edges: [{ from: 'a', to: 'unknown' }] })).status, 'failed');
});

test('media output is attached through the account-scoped asset route, not model data', async () => {
  const png = Buffer.from([137, 80, 78, 71]);
  const image = await invoke('generate_image', { title: 'Illustration', prompt: 'A leaf' }, { generateImage: async () => ({ bytes: png, mimeType: 'image/png' }) });
  assert.equal(image.artifact.kind, 'image');
  assert.match(image.artifact.data.url, /^\/api\/bot2\/assets\//);
  assert.deepEqual(image.media.bytes, png);
  assert.equal((await invoke('generate_image', { title: 'Unsupported', prompt: 'SVG' }, { generateImage: async () => ({ bytes: Buffer.from('x'), mimeType: 'image/svg+xml' }) })).status, 'failed');
});

test('credentials and opaque image bytes are removed before tool results reach model messages', () => {
  assert.deepEqual(sanitizeData({ title: 'model', headers: { Authorization: 'hidden' }, token: 'hidden', clientSecret: 'hidden', imageBase64: 'hidden', nested: { visible: 'yes' } }),
    { title: 'model', nested: { visible: 'yes' } });
  assert.equal(sanitizeData('https://user:pass@host/a?token=secret'), 'https://[redacted]@host/a?token=[redacted]');
});

const state = () => ({ context, turn: { steps: [] }, pendingJobs: [], attemptKeys: {}, recoveredSteps: [] });
const command = (id, action, args = {}) => ({ id, action, args, kind: 'read', label: action });

test('only a matching job ID and book can resolve the pending OCR step', () => {
  const run = state();
  run.turn.steps.push({ id: 'step', status: 'pending' });
  trackPendingJob(run, command('step', 'ocr.scan_document'), { job: { id: 'job-a' } }, Date.now());
  assert.equal(unfinished(run), true);
  reconcileJob(run, command('read', 'ocr.status'), { job: { id: 'job-b', status: 'completed' } });
  assert.equal(run.turn.steps[0].status, 'pending');
  reconcileJob(run, command('read', 'ocr.status', { folder: 'different', filename: 'other.pdf' }), { job: { id: 'job-a', status: 'completed' } });
  assert.equal(run.turn.steps[0].status, 'pending');
  reconcileJob(run, command('read', 'ocr.status'), { job: { id: 'job-a', status: 'completed' } });
  assert.equal(run.turn.steps[0].status, 'done');
  assert.equal(unfinished(run), false);
});

test('a successful verified retry may resolve a failed attempt, but uncertainty is retained', () => {
  const run = state();
  run.turn.steps.push({ id: 'failed', status: 'failed' }, { id: 'unknown', status: 'unknown' }, { id: 'success', status: 'done' });
  for (const id of ['failed', 'unknown', 'success']) recordAttempt(run, id, 'outline.align', {});
  reconcileRetry(run, 'success');
  assert.deepEqual(run.recoveredSteps, ['failed']);
  assert.equal(unfinished(run), true);
  assert.equal(run.turn.steps[1].status, 'unknown');
});

test('education and batch jobs complete only when their registered IDs are confirmed', () => {
  const run = state();
  run.turn.steps.push({ id: 'education', status: 'pending' }, { id: 'batch', status: 'pending' });
  trackPendingJob(run, command('education', 'study.education_generate', { id: 'set' }), { id: 'job' }, Date.now());
  trackPendingJob(run, command('batch', 'study.batch_start'), { batch: { id: 'batch-id' } }, Date.now());
  reconcileJob(run, command('read', 'study.education_generation', { id: 'wrong-set' }), { id: 'job', status: 'succeeded' });
  assert.equal(run.turn.steps[0].status, 'pending');
  reconcileJob(run, command('read', 'study.education_generation', { id: 'set' }), { id: 'job', status: 'succeeded' });
  reconcileJob(run, command('read', 'study.batch_status'), { batch: { id: 'batch-id', status: 'done' } });
  assert.equal(unfinished(run), false);
});
