// What the reader is told when a turn cannot finish. The model adapter's errors are recognised by
// name and fields, so this package does not depend on the one that raises them.
export type LibrarianModelFailure = Error & { failureKind?: string; httpStatus?: number; code?: string; providerDetail?: string };

export function modelFailure(error: unknown): LibrarianModelFailure | undefined {
  return error instanceof Error && (error.name === 'AiModelRequestError' || error.name === 'TimeoutError') ? error : undefined;
}

function reason({ name, failureKind, httpStatus }: LibrarianModelFailure): [string, string] {
  if (name === 'TimeoutError') return ['AI 모델의 응답이 제한 시간을 넘었습니다. 설정의 AI 모델에서 제한 시간을 늘리거나 더 빠른 모델을 선택해 주세요.', 'The AI model did not answer within the time limit.'];
  if (httpStatus === 429) return ['연결한 AI 서버의 요청 한도를 넘어 거절됐습니다(HTTP 429). 한도가 풀린 뒤 다시 묻거나 설정의 AI 모델에서 다른 기본 LLM을 선택해 주세요.', 'The AI server refused the request: rate limit exceeded.'];
  if (httpStatus === 402) return ['AI 서버의 크레딧이나 결제 한도가 부족해 거절됐습니다(HTTP 402). 공급자 계정을 확인하거나 다른 기본 LLM을 선택해 주세요.', 'The AI server refused the request: payment or credit required.'];
  if (httpStatus === 401 || httpStatus === 403) return [`AI 서버가 인증을 거부했습니다(HTTP ${httpStatus}). 설정의 AI 모델에서 서버의 API 키(Authorization 헤더)를 확인해 주세요.`, 'The AI server rejected the credentials.'];
  if (httpStatus === 404 || failureKind === 'model-unavailable') return ['AI 서버에서 선택한 모델이나 주소를 찾지 못했습니다. 설정의 AI 모델에서 서버 URL과 모델 이름을 확인해 주세요.', 'The AI server does not have the selected model or address.'];
  if (failureKind === 'output-limit') return ['AI 모델이 출력 한도에 닿아 답을 끝내지 못했습니다.', 'The model stopped at its output limit.'];
  if (failureKind === 'transient-transport' || (httpStatus ?? 0) >= 500) return [`AI 서버에 연결하지 못했거나 응답이 끊겼습니다${httpStatus && httpStatus >= 400 ? `(HTTP ${httpStatus})` : ''}. 잠시 뒤 다시 시도해 주세요.`, 'The connection to the AI server failed.'];
  return [`AI 서버가 요청을 처리하지 못했습니다${httpStatus && httpStatus >= 400 ? `(HTTP ${httpStatus})` : ''}.`, 'The AI server could not process the request.'];
}

export function modelFailureAnswer(failure: LibrarianModelFailure): string {
  const [korean, english] = reason(failure);
  // Provider text is shown as code so that Markdown turns nothing in it into a link or markup.
  const detail = failure.providerDetail?.replace(/[`\s]+/g, ' ').trim();
  return `${korean} (${english})${detail ? `\n\n공급자 메시지: \`${detail}\`` : ''}`;
}
