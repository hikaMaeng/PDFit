const ko = {
  compacting: '대화 요약 중',
  copyQuestion: '질문 복사', copyAnswer: '답변 복사', copied: '복사했습니다', copyFailed: '클립보드에 복사하지 못했습니다',
  name: '사서', history: '사서 대화 기록', newConversation: '새 대화', close: '사서 닫기', question: '사서에게 부탁하기', send: '질문 보내기', cancel: '실행 중단',
  empty: '서재 정리를 맡기거나 여러 책에 걸친 주제를 물어보세요.', attachImages: '이미지 첨부', attachPdfs: '서재에 등록할 PDF 첨부',
  imageAttachment: '첨부 이미지', imageLimit: '이미지는 3개까지 첨부할 수 있습니다.', imageType: 'PNG, JPEG, WebP 이미지를 3MB 이하로 첨부해 주세요.',
  queued: '모델 요청 대기 중', generating: (prefill?: 'waiting' | number) => prefill === 'waiting'
    ? '첫 응답 대기 중' : prefill === undefined ? '답변 작성 중' : `입력 처리 중 ${prefill}%`,
  working: '작업 중', reading: '화면을 확인하는 중', checking: '실행 결과 확인 중', cancelling: '중단하는 중',
  observing: '다른 탭의 작업 상태를 확인하는 중', checkingServer: '서버 실행 상태 확인 중',
  observerNotice: '이 대화는 다른 탭에서 실행 중입니다. 결과가 갱신되면 표시합니다.', rewrite: '마지막 질문 다시 작성',
  documentChanged: '서재 화면의 탭이 바뀌었습니다.', alreadyExecuted: '이미 실행한 작업입니다. 저장된 결과를 확인한 뒤 다시 요청해 주세요.',
  cancelUnknown: '중단 결과를 확인하지 못했습니다.', approve: '승인', decline: '거절', approval: '승인이 필요합니다',
  actions: (count: number) => `작업 ${count}개`, seconds: (count: number) => `${count}초`,
  rounds: (count: number, seconds: string) => `모델 호출 ${count}회 · ${seconds}초`, remove: (name: string) => `${name} 빼기`,
  correct: '정답', correctAnswer: (answer: string) => `오답 · 정답은 ${answer}`, retryQuiz: '다시 풀기', relationships: '도해 관계', download: '내려받기',
  partial: '일부 결과',
  resolution: { retry: '재시도로 해결', declined: '승인 거절', optional: '보조 검색 생략', duplicate: '재실행 생략' },
  status: { running: '작업 중', complete: '완료', failed: '실패', cancelled: '중단', incomplete: '미완료', done: '완료', pending: '진행 중', unknown: '결과 확인 불가' },
};

export type LibrarianText = typeof ko;

const en: LibrarianText = {
  compacting: 'Compacting conversation',
  copyQuestion: 'Copy question', copyAnswer: 'Copy answer', copied: 'Copied', copyFailed: 'Could not copy to the clipboard',
  name: 'Librarian', history: 'Librarian conversation history', newConversation: 'New conversation', close: 'Close the librarian', question: 'Ask the librarian', send: 'Send question', cancel: 'Stop',
  empty: 'Ask the librarian to organize your shelf, or about a topic across your books.', attachImages: 'Attach images', attachPdfs: 'Attach PDFs for library upload',
  imageAttachment: 'Image attachment', imageLimit: 'Attach up to 3 images.', imageType: 'Attach PNG, JPEG or WebP images of at most 3 MB.',
  queued: 'Waiting for the model', generating: prefill => prefill === 'waiting'
    ? 'Waiting for the first token' : prefill === undefined ? 'Writing the reply' : `Processing input ${prefill}%`,
  working: 'Working', reading: 'Reading context', checking: 'Checking action result', cancelling: 'Cancelling',
  observing: 'Checking the run in another tab', checkingServer: 'Checking the server run',
  observerNotice: 'This conversation is running in another tab. The result appears when it updates.', rewrite: 'Edit the last question',
  documentChanged: 'The library tab changed.', alreadyExecuted: 'This action was already executed. Check the saved result before retrying.',
  cancelUnknown: 'Cancellation status unknown.', approve: 'Approve', decline: 'Decline', approval: 'Approval needed',
  actions: count => `${count} actions`, seconds: count => `${count}s`,
  rounds: (count, seconds) => `${count} model calls · ${seconds}s`, remove: name => `Remove ${name}`,
  correct: 'Correct', correctAnswer: answer => `Correct answer: ${answer}`, retryQuiz: 'Try again', relationships: 'Diagram relationships', download: 'Download',
  partial: 'Partial results',
  resolution: { retry: 'Resolved on retry', declined: 'Declined', optional: 'Optional search skipped', duplicate: 'Repeat skipped' },
  status: { running: 'Working', complete: 'Complete', failed: 'Failed', cancelled: 'Cancelled', incomplete: 'Incomplete', done: 'Done', pending: 'Pending', unknown: 'Result unknown' },
};

// The app writes the reader's language preference to <html lang>.
export const librarianText = (language = typeof document === 'undefined' ? 'en' : document.documentElement.lang || navigator.language): LibrarianText =>
  language.toLowerCase().startsWith('ko') ? ko : en;
