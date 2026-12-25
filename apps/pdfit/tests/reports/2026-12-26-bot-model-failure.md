# 봇 모델 호출 실패 안내 시험 보고 (2026-12-26)

## 증상

운영 뷰어에서 봇이 같은 질문에 세 번 `The requested work could not finish. Review the recorded steps.`와 `실패`만 표시했다.

## 원인

- 운영 DB의 실패한 턴은 모델 호출 1회째에서 끝났다. 도구 실행 단계는 없다.
- 2026-12-26 00시(KST)대에 마지막 실패 턴의 저장된 메시지와 봇 도구 목록을 기본 LLM(`OpenRouter · nvidia/nemotron-3.5-super-vl:free`)에 다시 보냈다. 응답은 `HTTP 429`, `Rate limit exceeded: free-models-per-day`였다. 헤더 값은 `X-RateLimit-Limit: 50`, `X-RateLimit-Remaining: 0`이고 초기화 시각은 2026-12-26 09:00(KST)이다.
- 실패 턴의 저장 시각(2026-12-25 12:59, 15:21 UTC)에 받은 응답은 기록에 남지 않았다. 원인이 같은 날의 한도 소진이라는 판단은 위 재전송 결과에서 추정했다.
- 봇 서버가 모델 오류를 버려서 화면과 로그 어디에도 사유가 없었다.

50회를 어느 기능이 얼마나 썼는지는 확인하지 못했다. 모델 호출 수를 남기는 기록이 없다. 뉴런 로봇, 번역, 태그 제안도 같은 기본 LLM을 쓴다. 2026-12-25(UTC)에 저장된 로봇 말풍선은 4개다.

## 변경

- 모델 오류를 402·429, 401·403, 404와 모델 없음, 출력 한도, 연결 실패, 제한 시간으로 나눠 한국어 안내를 답에 적는다.
- 402·429는 공급자의 오류 문장을 240자까지 함께 보여 준다. JSON 응답에서만 읽는다.
- 실패한 턴의 오류 종류와 HTTP 상태를 서버 로그에 남긴다.
- 중단, 실행 한도, 그 밖의 실패 문구도 한국어로 바꿨다.

## 시험

| 명령 | 결과 |
| --- | --- |
| `npm run build:pdfit` | 성공. 빌드에 포함된 `test:bot2` 31건 통과 |
| `node --test apps/pdfit/tests/ai-model-timeout.test.mjs` | 10건 통과 |

## Chrome 실증

개발 서버(`npm run dev -- --no-build`, `af03b592` 위의 커밋 전 작업본)의 서재 화면에서 새 대화로 `[실패 안내 시험] 안녕`을 보냈다. 한도가 소진된 상태였다.

- 답에 `연결한 AI 서버의 요청 한도를 넘어 거절됐습니다(HTTP 429).`와 `공급자 메시지: Rate limit exceeded: free-models-per-day. …`가 표시됐고 아래에 `실패`가 붙었다.
- 서버 로그: `[bot2] Turn failed: AiModelRequestError transient-transport UPSTREAM_HTTP 429`
- 화면 증거: `test/20261226/bot-model-failure/library-429.jpg`

## 남은 것

- 운영에는 배포하지 않았다.
- 402, 401, 제한 시간, 연결 실패의 안내는 단위 시험만 했다.
- 시험 대화 `[실패 안내 시험] 안녕`이 소유자 계정의 봇 대화 목록에 남아 있다.
