const ko = {
  name: 'bot', history: '봇 대화 기록', newConversation: '새 대화', close: '봇 닫기', question: '봇에게 질문', send: '질문 보내기', cancel: '실행 중단',
  empty: '읽고 있는 책에 대해 묻거나 PDFit 작업을 부탁해 보세요.', attachImages: '이미지 첨부', attachPdfs: '서재에 등록할 PDF 첨부',
  ideas: '지금 쪽에서 아이디어 얻기', ideaPrompt: '지금 보고 있는 쪽을 읽고, 생각을 넓힐 수 있는 아이디어를 쪽 번호와 함께 제안해 주세요.',
  imageAttachment: '첨부 이미지', imageLimit: '이미지는 3개까지 첨부할 수 있습니다.', imageType: 'PNG, JPEG, WebP 이미지를 3MB 이하로 첨부해 주세요.',
  queued: '모델 요청 대기 중', generating: '답변 작성 중', working: '작업 중', reading: '화면을 확인하는 중', checking: '실행 결과 확인 중', cancelling: '중단하는 중',
  observing: '다른 탭 또는 문서의 작업 상태를 확인하는 중', checkingServer: '서버 실행 상태 확인 중',
  observerNotice: '이 대화는 다른 탭이나 문서에서 실행 중입니다. 결과가 갱신되면 표시합니다.', rewrite: '마지막 질문 다시 작성',
  documentChanged: '열려 있는 문서나 탭이 바뀌었습니다.', alreadyExecuted: '이미 실행한 작업입니다. 저장된 결과를 확인한 뒤 다시 요청해 주세요.',
  cancelUnknown: '중단 결과를 확인하지 못했습니다.', direct: 'PDFit 도구 직접 실행 · 모델 호출 없음',
  actions: (count: number) => `작업 ${count}개`, seconds: (count: number) => `${count}초`, goToPage: (page: number) => `${page}쪽으로 이동`,
  rounds: (count: number, seconds: string) => `모델 호출 ${count}회 · ${seconds}초`, remove: (name: string) => `${name} 빼기`,
  correct: '정답', correctAnswer: (answer: string) => `오답 · 정답은 ${answer}`, retryQuiz: '다시 풀기', relationships: '도해 관계', download: '내려받기',
  status: { running: '작업 중', complete: '완료', failed: '실패', cancelled: '중단', incomplete: '미완료', done: '완료', pending: '진행 중', unknown: '결과 확인 불가' },
};

export type BotText = typeof ko;

const en: BotText = {
  name: 'Bot', history: 'Bot conversation history', newConversation: 'New conversation', close: 'Close Bot', question: 'Ask Bot', send: 'Send question', cancel: 'Stop',
  empty: 'Ask about your reading or ask Bot to operate PDFit.', attachImages: 'Attach images', attachPdfs: 'Attach PDFs for library upload',
  ideas: 'Ideas from this page', ideaPrompt: 'Read the page I am viewing and suggest ideas worth exploring, citing page numbers.',
  imageAttachment: 'Image attachment', imageLimit: 'Attach up to 3 images.', imageType: 'Attach PNG, JPEG or WebP images of at most 3 MB.',
  queued: 'Waiting for the model', generating: 'Writing the reply', working: 'Working', reading: 'Reading context', checking: 'Checking action result', cancelling: 'Cancelling',
  observing: 'Checking the run in another tab or document', checkingServer: 'Checking the server run',
  observerNotice: 'This conversation is running in another tab or document. The result appears when it updates.', rewrite: 'Edit the last question',
  documentChanged: 'The active PDFit document or tab changed.', alreadyExecuted: 'This action was already executed. Check the saved result before retrying.',
  cancelUnknown: 'Cancellation status unknown.', direct: 'Ran a PDFit tool directly · no model call',
  actions: count => `${count} actions`, seconds: count => `${count}s`, goToPage: page => `Go to page ${page}`,
  rounds: (count, seconds) => `${count} model calls · ${seconds}s`, remove: name => `Remove ${name}`,
  correct: 'Correct', correctAnswer: answer => `Correct answer: ${answer}`, retryQuiz: 'Try again', relationships: 'Diagram relationships', download: 'Download',
  status: { running: 'Working', complete: 'Complete', failed: 'Failed', cancelled: 'Cancelled', incomplete: 'Incomplete', done: 'Done', pending: 'Pending', unknown: 'Result unknown' },
};

// The app writes the reader's language preference to <html lang>.
export const botText = (language = typeof document === 'undefined' ? 'en' : document.documentElement.lang || navigator.language): BotText =>
  language.toLowerCase().startsWith('ko') ? ko : en;
