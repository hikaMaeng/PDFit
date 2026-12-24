# 받은 공유 책 삭제의 HTTP 409 — 실행 보고 (2026-12-24)

계획: [shared-copy-removal-409-20261224](../plans/shared-copy-removal-409-20261224.md)

## 리비전과 배포

- 수정 커밋: `2df6d446`
- 배포 리비전: `5ff8d8c20d5a7b34bf71fff743c41cf571acc55e` (다른 세션의 폴더 삭제 수정 포함), 배포 ID `20261224T122714Z-5ff8d8c20d5a`, 버전 0.7.1
- Helios `release.json`의 리비전이 같고 `https://pdfit.neurondev.net/health`가 `ok:true`를 돌려줬다.

## 운영에서 확인한 사실

- 수정 전 오류 로그 `20261224-165553.err`: `copies.js:157`의 `SOURCE_CHANGED` 126건.
- 증상 화면의 계정에는 권한이 회수되고 경로가 빈 사본 행이 하나 있었다. 그 공유 객체의 크기 5,680,316바이트가 보낸 계정의 `Rima_Sweater_EN2512.pdf`와 같다. 409가 떴지만 이 책의 삭제는 끝난 상태였다.

## 격리 시험

- 수정 전 `shared-copy-removal.test.mjs`: 운영 로그와 같은 `copies.js:157:43`의 `SOURCE_CHANGED`로 실패.
- 수정 후 `shared-copy-removal.test.mjs`, `book-sharing.test.mjs`: 2건 통과.

## Chrome 확인

- 공개 주소의 신규등록: 30개 표시, 오류 띠 없음.
- 새로고침: `POST /api/folders/refresh` 200, `GET /api/folders/recent-books` 200, `GET /api/drive/library-tags/summary` 200.
- 배포 뒤 오류 로그 `20261224-213333.err`의 `SOURCE_CHANGED`: 0건(확인 시점까지).

## 하지 않은 확인

- 운영에서 받은 공유 책을 실제로 삭제하는 확인. 공유를 새로 만들고 책을 지워야 해서 하지 않았다.
- 공유함 화면. 확인한 계정에는 지금 받은 책이 없다.
