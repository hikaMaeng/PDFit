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

배포 후 기록한다.
