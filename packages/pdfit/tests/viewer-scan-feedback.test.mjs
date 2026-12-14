import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanFeedback } from '../dist/front/components/ViewerToolbar/scanFeedback.js';
import { scanKeys } from '../dist/front/components/ViewerToolbar/resource.js';
import { scanMessages } from '../dist/front/i18n/scanMessages.js';

const running = {
  id: 'scan-job', status: 'running', startPage: 320, pageCount: 600,
  activePages: [321, 322, 323, 324, 325], processedPages: 1,
};
const ready = { requestFailed: false, pagesFailed: false, hasPages: true };
const t = (key, values) => values ? [key, values] : key;

test('a scanned-pages list failure leaves the live job available', () => {
  const feedback = scanFeedback(running, { ...ready, pagesFailed: true }, t);

  assert.equal(feedback.job, running);
  assert.equal(feedback.job.activePages.length, 5);
  assert.equal(feedback.notice, null);
  assert.equal(feedback.pagesNotice, scanKeys.pagesFailed);
});

test('a lost job connection hides stale progress and suppresses list notices', () => {
  for (const pagesFailed of [true, false]) {
    assert.deepEqual(scanFeedback(running, { requestFailed: true, pagesFailed, hasPages: false }, t), {
      job: null, notice: scanKeys.requestFailed, pagesNotice: null,
    });
  }
  assert.deepEqual(running.activePages, [321, 322, 323, 324, 325]);
  assert.equal(scanFeedback(running, ready, t).job, running);
});

test('job completion and job failure stay distinct from page-list loading and errors', () => {
  const stopped = { ...running, status: 'stopping', failedPage: 324 };
  const failure = scanFeedback(stopped, { ...ready, pagesFailed: true }, t);
  assert.deepEqual(failure.notice, [scanKeys.failed, { page: 324 }]);
  assert.equal(failure.pagesNotice, scanKeys.pagesFailed);

  const completed = scanFeedback({ ...running, status: 'completed' }, { ...ready, hasPages: false }, t);
  assert.equal(completed.notice, scanKeys.completed);
  assert.equal(completed.pagesNotice, scanKeys.loading);
});

test('all scan locales have a separate page-list error and label the count as current work', () => {
  for (const key of [scanKeys.requestFailed, scanKeys.pagesFailed, scanKeys.progress, scanKeys.activeCount]) {
    assert.equal(scanMessages[key].length, 12);
    assert.ok(scanMessages[key].every(message => message.trim()));
  }
  assert.ok(scanMessages[scanKeys.progress].every(message => message.includes('{count}')));
  assert.ok(scanMessages[scanKeys.activeCount].every(message => message.includes('{count}')));
  assert.equal(scanMessages[scanKeys.pagesFailed][1], '스캔한 페이지 목록을 불러오지 못했습니다.');
  assert.equal(scanMessages[scanKeys.progress][1], '동시에 {count}페이지 스캔 중');
  assert.equal(scanMessages[scanKeys.activeCount][1], '동시 {count}건');
});
