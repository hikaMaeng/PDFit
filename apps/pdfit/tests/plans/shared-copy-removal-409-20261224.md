# 받은 공유 책 삭제의 HTTP 409

## 증상

2026-12-24 신규등록 화면에서 책을 삭제하면 "요청을 처리하지 못했습니다 (HTTP 409)."가 떴다. 운영 오류 로그 `20261224-165553.err`에는 `book-sharing/copies.js:157`의 `SOURCE_CHANGED`가 126건 쌓였다.

## 원인

받은 책을 삭제하면 `createInboxCopies.check()`가 권한이 회수된 사본의 파일 삭제를 등록하고 `folders-changed`를 낸다. 이 알림이 공유 상태를 다시 점검하게 만든다. 사본 행의 경로는 디스크 삭제가 끝나야 비므로 두 번째 점검도 같은 행을 읽고 삭제를 또 등록한다. 두 번째 등록이 순서를 기다리는 동안 첫 삭제가 끝나면, 확인 쿼리가 0건이 되어 409를 던진다. 점검은 모든 API 요청 앞에서 돌고 같은 실행을 함께 기다리므로, 그때 들어온 요청이 모두 409를 받는다. 409 응답 본문은 HTML이라 화면에는 상태 코드만 나왔다.

## 수정

- 삭제를 이미 등록한 사본은 점검 대상에서 뺀다.
- 목록을 읽은 뒤에 옮겨지거나 지워진 사본은 건너뛴다. 그 경로의 파일은 지우지 않고, 요청도 실패시키지 않는다.

## 시험

1. `npm run build:server --workspace=pdfit`
2. `apps/pdfit`에서 `node --test tests/account-isolation/shared-copy-removal.test.mjs tests/account-isolation/book-sharing.test.mjs` (Docker 필요)
3. 배포 뒤 Chrome에서 공개 주소의 신규등록과 공유함을 열어 409가 없는지 확인한다. 운영의 책을 지우는 확인은 사용자 승인을 받는다.

합격 기준: 사본 삭제 요청이 오류 없이 끝나고, 사본 목록과 보류 파일 작업이 비며, 배포 뒤 오류 로그에 `SOURCE_CHANGED`가 새로 쌓이지 않는다.
