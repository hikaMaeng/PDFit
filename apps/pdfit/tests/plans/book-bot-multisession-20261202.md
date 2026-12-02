# Bot 동시 채팅 시험 계획

2026-12-02 KST 작성.

## 환경

별도 Compose 프로젝트와 PostgreSQL 데이터 경로에 Free를 배포한다. 프로젝트 이름은 `pdfit-bot-pages-`로 시작하고, 운영 포트 15203과 겹치지 않는 루프백 포트를 쓴다. `node apps/pdfit/tests/viewer-scan-browser.mjs --fixtures <books-dir>`로 합성 PDF를 만들고 `npm run deploy:standalone`을 실행한다.

`Scan/Parallel.pdf`의 채팅 기록과 AI 서버 설정이 비어 있는지 확인한다. `PDFIT_TEST_ORIGIN`, `PDFIT_TEST_PROJECT`, `PDFIT_TEST_CONTAINER`, `PDFIT_TEST_OUTPUT`을 설정하고 `node apps/pdfit/tests/book-bot-multisession-browser.mjs`를 실행한다. 테스트가 동시 요청 2개를 허용하는 모델 서버를 등록하고, 종료할 때 설정을 지운다.

## 절차와 기대 결과

1. 저장된 채팅이 없는 책에서 첫 질문을 보내고 모델 응답을 중간에 멈춘다. **이전 채팅**에서 아직 저장 중인 채팅을 선택하면 같은 부분 응답이 보인다.
2. 첫 답변이 끝나기 전에 **새 채팅**을 열어 두 번째 질문을 보낸다. 두 응답이 동시에 모델 서버에 도착해야 한다. 같은 채팅의 중복 요청에는 HTTP 409를 반환한다.
3. 두 번째 답변을 먼저 마치고 입력창에 새 초안을 적는다. 첫 채팅으로 돌아가 Bot 패널을 닫았다 열면 부분 응답이 이어진다. 두 번째 채팅의 초안은 돌아갔을 때 그대로 보인다.
4. 첫 답변이 백그라운드에서 끝나면 목록에 생성된 제목이 표시된다. 두 세션 API와 새로고침한 뷰어에서 각각의 질문과 답변이 올바른 채팅에 남았는지 대조한다.

툴바와 대화상자는 **Bot**, 입력창은 **질문**, 버튼은 **질문 보내기**, **이전 채팅**, **새 채팅**으로 찾는다. 채팅 목록에서 제목으로 세션을 고른다. 모델 요청 시작·완료 순서, HTTP 상태, 세션별 저장 건수, 브라우저 오류, 화면 캡처와 Playwright 트레이스를 남긴다.
