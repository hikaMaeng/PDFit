# AI 서버 주소 제한 제거 시험 보고 (2026-12-24)

## 변경

- 설치 소유자가 아닌 계정의 AI 서버 주소 허용 목록을 없앴다. 저장, 기본 모델 선택, 요청 단계에서 주소를 검사하지 않는다.
- `/chat/completions`로 끝나는 서버 URL은 그 부분을 떼고 저장한다.
- MCP 서버의 허용 출처(`PDFIT_AI_ALLOWED_ORIGINS`)와 교육 서버 토큰 조건은 그대로다.

## 원인

운영 `.env`에 `PDFIT_AI_ALLOWED_ORIGINS`가 없어, 이전 대상이 아닌 계정은 어떤 AI 서버도 저장하지 못했다.

## 로컬 시험

| 명령 | 결과 |
| --- | --- |
| `npm run build:pdfit` | 성공 |
| `node --test apps/pdfit/tests/ai-server-settings.test.mjs` | 1건 통과 |
| `node --test apps/pdfit/tests/account-settings-policy.test.mjs` | 5건 통과 |
| `node --test apps/pdfit/tests/ai-model-timeout.test.mjs` | 9건 통과 |
| `node --test apps/pdfit/tests/viewer-mcp.test.mjs` | 3건 통과 |

## 운영 확인

- 배포: `bff3f18f` 네이티브 설치 성공, 공개 HTTPS 200.
- Chrome, `hika00@gmail.com`(설치 소유자 계정): 새 서버 창의 URL 칸은 비어 있었다. `OpenRouter` 서버를 `https://openrouter.ai/api/v1/chat/completions`로 저장하니 목록에 `https://openrouter.ai/api/v1`로 표시됐다. LLM 모델 `nvidia/nemotron-3.5-super-vl:free`를 추가했다.
- 미실행: 소유자가 아닌 계정의 저장, OpenRouter 실제 호출, 기본 LLM 변경. 실제 호출에는 사용자가 직접 넣어야 하는 API 키가 필요하다.

## 확인된 별도 문제

계정 이전 때 소유자의 AI 서버 설정 두 건(그중 하나는 `Authorization` 헤더 포함)이 다른 두 계정 DB에 복사돼 있다. 이번 변경에서는 운영 데이터를 고치지 않았다.

## 2026-12-25 기본 LLM 변경과 봇 호출

사용자 지시에 따라 Chrome에서 `hika00` 계정의 기본 LLM을 `OpenRouter · nvidia/nemotron-3.5-super-vl:free`로 바꿔 저장했다. 변경 전 값은 `apibond · qwen4-35b`다.

- 봇에 "지금 연결된 모델로 한 문장 자기소개를 해 줘."를 보냈고 **실패**했다. 화면에는 `The requested work could not finish. Review the recorded steps.`와 `실패`가 표시됐다.
- 이때 `OpenRouter` 서버에는 추가 헤더가 없었다. 인증 키가 없는 것이 원인으로 보이지만 확인하지는 못했다. 봇 서버의 실패 처리(`packages/pdfit-bot2/src/server/index.ts`)는 공급자 오류를 남기지 않는다.
- 기본 LLM은 OpenRouter로 둔 상태다. 키를 넣기 전에는 이 계정의 LLM 기능이 실패할 수 있다.

## 2026-12-25 봇 실패 원인과 재확인

- 뷰어에서 "이 페이지 요약"도 같은 문구로 실패했다. 운영 DB를 보니 `OpenRouter` 서버의 `Authorization` 값이 73자였고 `Bearer `로 시작하지 않았다(값은 출력하지 않았다).
- 설정 화면에서 값 앞에 `Bearer `만 붙여 저장했다. 저장 뒤 값은 80자이고 `Bearer `로 시작한다.
- Chrome, `7가지 프로젝트로 배우는 LLM AI 에이전트 개발.pdf` 30쪽에서 새 대화로 "이 페이지 요약"을 보냈다. 요약이 표시됐고, 호출 기록은 `nvidia/nemotron-3.5-super-vl:free`, 모델 호출 1회, 18.1초, 첫 토큰 0.5초, 입력 9,162토큰이다.
- 남은 문제: 인증 실패 때 봇은 영어 일반 문구만 보여 주고 공급자 오류를 남기지 않는다.
