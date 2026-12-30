import type { Bot2Turn } from '../common/protocol/bot2/index.js';
import { actionFor } from '../common/actions.js';

const ko = {
  compacting: '대화 요약 중',
  context: '컨텍스트 길이', compactAt: '80%에 도달하면 대화를 요약합니다', estimated: '추정',
  compactFailed: '요약 실패 · 다음 요청에서 재시도합니다',
  contextPercent: (n: number) => `${n}% 사용 (${100 - n}% 남음)`,
  contextCount: (used: string, limit: string) => `${used} / ${limit} 토큰`,
  compactCount: (n: number) => `대화 요약 ${n}회`,
  copyQuestion: '질문 복사', copyAnswer: '답변 복사', copied: '복사했습니다', copyFailed: '클립보드에 복사하지 못했습니다',
  interruption: {
    worker_expired: '서버가 90초 동안 작업 상태를 갱신하지 않아 처리를 종료했습니다.',
    worker_lost: '서버에서 이 요청을 처리하던 작업이 종료됐습니다.',
    browser_unclaimed: '90초 안에 뷰어가 작업을 받지 못했습니다.',
    browser_unstarted: '뷰어가 작업을 받았지만 90초 안에 실행하지 않았습니다.',
    browser_result: '뷰어의 실행 결과나 진행 신호가 90초 동안 도착하지 않았습니다.',
    legacy: '서버가 처리를 중단했습니다. 당시 기록에는 중단 사유가 없습니다.',
  },
  missingRound: (n: number) => `${n}번째 모델 호출의 응답을 저장하지 못했습니다.`,
  lastDone: (label: string) => `마지막 완료 작업은 ‘${label}’입니다.`,
  noComment: '이 요청에는 코멘트 저장 기록이 없습니다.',
  edited: '코멘트 편집은 완료됐습니다. 본문을 다시 저장할 필요가 없습니다.',
  noProof: '요청을 마쳤다는 근거가 부족합니다. 위 답변과 작업 내역을 확인해 주세요.',
  checkBeforeRetry: (label: string) => `‘${label}’ 결과를 먼저 확인하고, 빠진 작업만 다시 요청해 주세요.`,
  retry: '마지막 질문을 다시 보낼 수 있습니다.',
  reference: (id: string) => `요청 번호 ${id}`,
  name: 'bot', history: '봇 대화 기록', newConversation: '새 대화', close: '봇 닫기', question: '봇에게 질문', send: '질문 보내기', cancel: '실행 중단',
  empty: '읽고 있는 책에 대해 묻거나 PDFit 작업을 부탁해 보세요.', attachImages: '이미지 첨부', attachPdfs: '서재에 등록할 PDF 첨부',
  ideas: '지금 쪽에서 아이디어 얻기', ideaPrompt: '지금 보고 있는 쪽을 읽고, 생각을 넓힐 수 있는 아이디어를 쪽 번호와 함께 제안해 주세요.',
  imageAttachment: '첨부 이미지', imageLimit: '이미지는 3개까지 첨부할 수 있습니다.', imageType: 'PNG, JPEG, WebP 이미지를 3MB 이하로 첨부해 주세요.',
  queued: '모델 요청 대기 중', generating: (prefill?: 'waiting' | number) => prefill === 'waiting'
    ? '첫 응답 대기 중' : prefill === undefined ? '답변 작성 중' : `입력 처리 중 ${prefill}%`,
  working: '작업 중', reading: '화면을 확인하는 중', checking: '실행 결과 확인 중', cancelling: '중단하는 중',
  observing: '다른 탭 또는 문서의 작업 상태를 확인하는 중', checkingServer: '서버 실행 상태 확인 중',
  observerNotice: '이 대화는 다른 탭이나 문서에서 실행 중입니다. 결과가 갱신되면 표시합니다.', rewrite: '마지막 질문 다시 작성',
  documentChanged: '열려 있는 문서나 탭이 바뀌었습니다.', alreadyExecuted: '이미 실행한 작업입니다. 저장된 결과를 확인한 뒤 다시 요청해 주세요.',
  cancelUnknown: '중단 결과를 확인하지 못했습니다.', direct: 'PDFit 도구 직접 실행 · 모델 호출 없음',
  actions: (count: number) => `작업 ${count}개`, seconds: (count: number) => `${count}초`, goToPage: (page: number) => `${page}쪽으로 이동`,
  rounds: (count: number, seconds: string) => `모델 호출 ${count}회 · ${seconds}초`, remove: (name: string) => `${name} 빼기`,
  correct: '정답', correctAnswer: (answer: string) => `오답 · 정답은 ${answer}`, retryQuiz: '다시 풀기', relationships: '도해 관계', download: '내려받기',
  partial: '일부 결과',
  resolution: { retry: '재시도로 해결', declined: '승인 거절', optional: '보조 검색 생략', duplicate: '재실행 생략' },
  status: { running: '작업 중', complete: '완료', failed: '실패', cancelled: '중단', incomplete: '미완료', done: '완료', pending: '진행 중', unknown: '결과 확인 불가' },
};

export type BotText = typeof ko;

const en: BotText = {
  compacting: 'Compacting conversation',
  context: 'Context window', compactAt: 'Auto-compact at 80%', estimated: 'Estimated',
  compactFailed: 'Compaction failed · Retrying on the next request',
  contextPercent: (n: number) => `${n}% used (${100 - n}% left)`,
  contextCount: (used: string, limit: string) => `${used} / ${limit} tokens`,
  compactCount: (n: number) => `Compactions: ${n}`,
  copyQuestion: 'Copy question', copyAnswer: 'Copy answer', copied: 'Copied', copyFailed: 'Could not copy to the clipboard',
  interruption: {
    worker_expired: 'The server stopped processing after 90 seconds without a progress update.',
    worker_lost: 'The server task handling this request stopped.',
    browser_unclaimed: 'The viewer did not collect the action within 90 seconds.',
    browser_unstarted: 'The viewer received the action but did not start it within 90 seconds.',
    browser_result: 'No result or progress update arrived from the viewer for 90 seconds.',
    legacy: 'Processing stopped. The original record does not specify why.',
  },
  missingRound: n => `No response was saved for model call #${n}.`,
  lastDone: label => `Last completed action: ${label}.`,
  noComment: 'No comment save was recorded for this request.',
  edited: 'The comment was edited. Do not save the same text again.',
  noProof: 'Completion could not be verified. Check the reply and action details above.',
  checkBeforeRetry: label => `Check the result of “${label}” first and request only the missing work.`,
  retry: 'You can resend the last question.',
  reference: id => `Request ID ${id}`,
  name: 'Bot', history: 'Bot conversation history', newConversation: 'New conversation', close: 'Close Bot', question: 'Ask Bot', send: 'Send question', cancel: 'Stop',
  empty: 'Ask about your reading or ask Bot to operate PDFit.', attachImages: 'Attach images', attachPdfs: 'Attach PDFs for library upload',
  ideas: 'Ideas from this page', ideaPrompt: 'Read the page I am viewing and suggest ideas worth exploring, citing page numbers.',
  imageAttachment: 'Image attachment', imageLimit: 'Attach up to 3 images.', imageType: 'Attach PNG, JPEG or WebP images of at most 3 MB.',
  queued: 'Waiting for the model', generating: prefill => prefill === 'waiting'
    ? 'Waiting for the first token' : prefill === undefined ? 'Writing the reply' : `Processing input ${prefill}%`,
  working: 'Working', reading: 'Reading context', checking: 'Checking action result', cancelling: 'Cancelling',
  observing: 'Checking the run in another tab or document', checkingServer: 'Checking the server run',
  observerNotice: 'This conversation is running in another tab or document. The result appears when it updates.', rewrite: 'Edit the last question',
  documentChanged: 'The active PDFit document or tab changed.', alreadyExecuted: 'This action was already executed. Check the saved result before retrying.',
  cancelUnknown: 'Cancellation status unknown.', direct: 'Ran a PDFit tool directly · no model call',
  actions: count => `${count} actions`, seconds: count => `${count}s`, goToPage: page => `Go to page ${page}`,
  rounds: (count, seconds) => `${count} model calls · ${seconds}s`, remove: name => `Remove ${name}`,
  correct: 'Correct', correctAnswer: answer => `Correct answer: ${answer}`, retryQuiz: 'Try again', relationships: 'Diagram relationships', download: 'Download',
  partial: 'Partial results',
  resolution: { retry: 'Resolved on retry', declined: 'Declined', optional: 'Optional search skipped', duplicate: 'Repeat skipped' },
  status: { running: 'Working', complete: 'Complete', failed: 'Failed', cancelled: 'Cancelled', incomplete: 'Incomplete', done: 'Done', pending: 'Pending', unknown: 'Result unknown' },
};

// The app writes the reader's language preference to <html lang>.
export const botText = (language = typeof document === 'undefined' ? 'en' : document.documentElement.lang || navigator.language): BotText =>
  language.toLowerCase().startsWith('ko') ? ko : en;

export function failureDetails(turn: Bot2Turn, t: BotText): string[] {
  const { interruption, steps } = turn;
  const lines: string[] = [];
  if (interruption?.round) lines.push(t.missingRound(interruption.round));
  if (interruption) lines.push(t.interruption[interruption.reason]);
  const unresolved = steps.filter(step => !step.recovered && ['unknown', 'pending', 'failed'].includes(step.status));
  for (const step of unresolved) lines.push([step.label, t.status[step.status], step.message].filter(Boolean).join(' · '));
  const check = steps.find(step => {
    const kind = actionFor(step.action)?.kind;
    return (kind === 'change' || kind === 'job') && (step.status === 'unknown' || step.status === 'pending' || interruption && step.status === 'done');
  });
  if (check) lines.push(t.checkBeforeRetry(check.label));
  else if (interruption) {
    const lastDone = [...steps].reverse().find(step => step.status === 'done');
    if (lastDone) lines.push(t.lastDone(lastDone.label));
    if (/코멘트|댓글|\bcomments?\b/i.test(turn.question) && steps.every(step => actionFor(step.action)?.kind === 'read')) lines.push(t.noComment);
    lines.push(t.retry);
  }
  if (!lines.length && turn.status === 'incomplete') {
    const edited = steps.some(step => step.status === 'done' && /^(comments.edit|drive.comment_edit)$/.test(step.action));
    lines.push(edited ? t.edited : /코멘트|댓글|comments?/i.test(turn.question) &&
      !steps.some(step => step.status === 'done' && step.action.includes('comment')) ? t.noComment : t.noProof);
  }
  return lines;
}
