import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookCommentsModel } from '../dist/front/components/book-comments/model.js';
import { groupBookIndexEntries, prepareBookIndexEntries } from '../dist/front/model/book-index/groups.js';
import { BookBotSessionModel } from '../dist/front/components/book-bot/sessionModel.js';
import { pageOcrModel } from '../dist/front/model/pageOcr.js';
import { pageSpeechScriptModel } from '../dist/front/model/pageSpeechScript.js';
import { TranslationPageModel } from '../dist/front/model/page-translation/page.js';

test('bot drafts skip the log and streaming keeps saved turns and controls stable', () => {
  const turns = [{ id: 'first', question: 'Example', answer: 'Saved text' }];
  const model = new BookBotSessionModel({}, 'test', { id: 'session', turns });
  const log = model.getLogVersion();
  const controls = model.getControlsVersion();
  model.edit('Next question');
  assert.equal(model.getDraft(), 'Next question');
  assert.equal(model.getLogVersion(), log);
  assert.equal(model.getControlsVersion(), controls);
  model.updatePart({ kind: 'text', index: 0, text: 'First' });
  model.updatePart({ kind: 'text', index: 0, text: ' part' });
  assert.equal(model.pendingParts[0].text, 'First part');
  assert.equal(model.session.turns, turns);
  assert.equal(model.getLogVersion(), log + 2);
  assert.equal(model.getControlsVersion(), controls);
});

test('OCR edits notify the input without republishing the panel', () => {
  const model = new pageOcrModel.constructor();
  model.state = { status: 'ready', result: { revision: 'a'.repeat(64), text: 'Saved', source: 'text-layer' } };
  model.edit();
  const panel = model.getPanelVersion();
  let notified = 0;
  const stop = model.subscribe(() => notified++);
  model.changeDraft('Updated');
  model.changeDraft('Updated');
  stop();
  assert.equal(notified, 1);
  assert.equal(model.state.draft, 'Updated');
  assert.equal(model.getPanelVersion(), panel);
  model.cancelEdit();
  assert.equal(model.state.status, 'ready');
  assert.notEqual(model.getPanelVersion(), panel);
});

test('narration audio and text update individual rows while insertions update the list', () => {
  const model = new pageSpeechScriptModel.constructor();
  model.value = { scriptRevision: 's', sentences: ['Hello', 'World'], lineIds: ['a', 'b'] };
  const panel = model.getPanelVersion();
  model.markAudioReady('s', 'b');
  assert.equal(model.audioReady('b'), true);
  assert.equal(model.audioReady('a'), false);
  assert.equal(model.getPanelVersion(), panel);
  model.beginEdit();
  const editor = model.getPanelVersion();
  model.changeLine(0, 'Changed');
  assert.equal(model.draft[0].text, 'Changed');
  assert.equal(model.draft[1].text, 'World');
  assert.equal(model.getPanelVersion(), editor);
  model.insertLine(1);
  assert.notEqual(model.getPanelVersion(), editor);
});

test('translation editors publish text and button eligibility independently of the body', () => {
  const model = new TranslationPageModel({ folder: '', filename: 'Book.pdf', page: 1 }, null,
    'test', new AbortController().signal, () => () => {});
  model.loaded = true;
  model.loading = false;
  model.setMode('manual');
  const manual = model.getBodyVersion();
  assert.equal(model.canTranslate, false);
  model.setDraft('Hello');
  assert.equal(model.getDraft(), 'Hello');
  assert.equal(model.canTranslate, true);
  assert.equal(model.getBodyVersion(), manual);
  model.beginResultEdit();
  const edit = model.getBodyVersion();
  assert.notEqual(edit, manual);
  model.setResultMarkdown('Bonjour');
  assert.equal(model.getResultMarkdown(), 'Bonjour');
  assert.equal(model.canSaveResult, true);
  assert.equal(model.getBodyVersion(), edit);
  model.cancelResultEdit();
  assert.notEqual(model.getBodyVersion(), edit);
});

test('comment image and reference errors update the editor only', () => {
  const model = new bookCommentsModel.constructor();
  model.setMode('edit', 'id');
  const board = model.getBoardVersion();
  const editor = model.getVersion();
  model.addImages([{ name: 'empty.png', size: 0 }]);
  assert.equal(model.imageError, true);
  assert.notEqual(model.getVersion(), editor);
  model.referencePagesError = true;
  model.clearReferencePagesError();
  assert.equal(model.referencePagesError, false);
  assert.equal(model.getBoardVersion(), board);
  model.setMode('read');
  assert.notEqual(model.getBoardVersion(), board);
});

test('index filtering preserves numeric order, sections and row identities', () => {
  const entries = ['Alpha 10', 'Alpha 2', 'Book', '가나'].map(term => ({ term, pages: [1] }));
  const prepared = prepareBookIndexEntries(entries, 'ko');
  const match = groupBookIndexEntries(prepared, 'ALPHA');
  assert.deepEqual(match.groups.get('a'), [entries[1], entries[0]]);
  assert.equal(match.results[0], entries[1]);
  assert.equal(groupBookIndexEntries(prepared, '가').groups.get('가')[0], entries[3]);
  assert.equal(groupBookIndexEntries(prepared, '').results.length, entries.length);
});
