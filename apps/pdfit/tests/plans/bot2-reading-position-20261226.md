# 뷰어 Bot 읽기 위치 액션 시험 계획

## 대상

`library.reading_progress`와 `library.set_reading_progress`. 뷰어는 읽기 위치를 `viewer_state`(`/api/viewer-state`)에 저장한다. 두 액션은 `/api/progress`를 읽고 썼다. 뷰어는 이 주소에 쓰지 않는다.

## 인수 기준

| 번호 | 기준 |
| --- | --- |
| P1 | 열린 책의 저장 위치를 물으면 뷰어가 저장한 값이 나온다 |
| P2 | 열린 책의 위치를 바꾸면 화면이 그 쪽으로 이동하고 새로고침해도 유지된다 |
| P3 | 열지 않은 책의 위치를 조회하고 바꿀 수 있다. 확대율과 보기 방식은 그대로 남는다 |

## 자동 시험

`npm run test:bot2`의 `packages/pdfit-bot2/tests/actions.test.mjs`. 조회 주소, 열린 책의 화면 이동, 닫힌 책의 저장 본문과 `X-Pdfit-Page-Revision` 값을 확인한다.

## 실증 시험

개발 서버(`npm run dev`)와 실제 Google Chrome에서 뷰어 Bot에게 말로 시켜 확인한다. 저장 값은 `GET /api/viewer-state`로 대조한다. 개발 서버는 운영 DB를 쓰므로 시험 전에 두 책의 저장 값을 적어 두고 끝난 뒤 되돌린다.
