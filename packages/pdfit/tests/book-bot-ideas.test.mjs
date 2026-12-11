import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBookBotQuestion } from '../dist/common/protocol/book-bot/index.js';
import { answerBookIdea, IdeaSourceError, ideaRanges } from '../dist/server/book-bot/ideas.js';

const outline = [
  { key: '0', title: '들어가기', depth: 0, page: 2 },
  { key: '1', title: 'Chapter', depth: 0, page: 5 },
  { key: '1.0', title: 'Section', depth: 1, page: 5 },
  { key: '1.1', title: 'Unlinked row', depth: 1, page: null },
  { key: '2', title: 'Next chapter', depth: 0, page: 10 },
];
const source = { title: 'A book', outline };

test('Ideas use a subsection and a distinct book introduction', async () => {
  assert.deepEqual(ideaRanges(outline, 6, 12), {
    section: { title: 'Section', first: 5, last: 9 },
    preface: [{ title: '들어가기', first: 2, last: 4 }],
    opening: [],
  });
  const opened = [];
  await answerBookIdea({
    source, currentPage: 6, pageCount: 12, question: 'Ideas for page 6',
    read: async (page) => { opened.push(page); return page === 9 ? null : page === 3 ? '' : 'Text on ' + page; },
    fits: () => true,
    complete: async (messages, progress) => {
      assert.equal(progress.phase, 'generating');
      const evidence = JSON.parse(messages[1].content);
      assert.deepEqual(evidence.current.map(item => item.page), [6]);
      assert.deepEqual(evidence.section.pages.map(item => item.page), [5, 7, 8]);
      assert.deepEqual(evidence.introduction.pages.map(item => item.page), [2, 4]);
      assert.equal(evidence.section.unreadable, 1);
      assert.equal(evidence.introduction.unreadable, 0);
      return 'What follows from this example?';
    },
  });
  assert.deepEqual(opened, [6, 5, 7, 8, 9, 2, 3, 4]);
});

test('Every page in a long section reaches a model batch', async () => {
  const batched = new Set();
  let calls = 0;
  await answerBookIdea({
    source, currentPage: 6, pageCount: 12, question: 'Ideas for page 6',
    read: async (page) => 'content '.repeat(1400) + 'END OF PAGE ' + page,
    fits: (messages) => messages[1].content.length < 4300,
    complete: async (messages, progress) => {
      calls++;
      const evidence = JSON.parse(messages[1].content);
      if (progress.phase === 'generating') {
        assert.equal(evidence.currentPage, 6);
        assert.ok(evidence.section.notes && evidence.introduction.notes);
        return 'How would you apply this example?';
      }
      for (const part of evidence.pages) {
        if (part.text.endsWith('END OF PAGE ' + part.page)) batched.add(part.page);
      }
      return 'Notes';
    },
  });
  assert.ok(calls > 2);
  assert.deepEqual([...batched].sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9]);
});

test('Missing current text stops the turn before model generation', async () => {
  const opened = [];
  await assert.rejects(answerBookIdea({
    source, currentPage: 6, pageCount: 12, question: 'Ideas',
    read: async (page) => { opened.push(page); return null; },
    fits: () => true, complete: () => assert.fail('a model was called'),
  }), IdeaSourceError);
  assert.deepEqual(opened, [6]);
});

test('Ideas require a page and exclude ordinary input attachments and viewer commands', () => {
  const idea = { sessionId: null, turnId: '5f518248-dcb2-42c2-b863-c56088d299ee', revision: 0, question: 'Ideas', idea: true };
  assert.equal(parseBookBotQuestion({ ...idea, currentPage: 6 }).idea, true);
  assert.equal(parseBookBotQuestion({ ...idea, currentPage: 6, language: 'ko' }).language, 'ko');
  assert.equal(parseBookBotQuestion({ ...idea, currentPage: 6, language: ['ko'] }), null);
  assert.equal(parseBookBotQuestion(idea), null);
  assert.equal(parseBookBotQuestion({ ...idea, currentPage: 6, viewer: { page: 6 } }), null);
  assert.equal(parseBookBotQuestion({ ...idea, currentPage: 6, selectedText: 'draft selection' }), null);
  assert.equal(parseBookBotQuestion({ ...idea, idea: undefined }).question, 'Ideas');
});
