# 목차 팝업 스크롤 위치 시험 계획

2026-12-03 KST

## 목표

같은 PDF를 보는 동안 목차를 다시 열면 닫기 전 위치가 표시되는지 확인한다.

## 환경

Free 뷰어 URL과 WebGPU를 쓸 수 있는 Chrome이 필요하다. 테스트는 브라우저에서 3쪽 PDF와 목차 100개를 응답으로 제공한다. 쓰기 요청도 브라우저에서 처리한다.

## 절차와 기대 결과

1. `PDFIT_TEST_ORIGIN`과 `PDFIT_TEST_ARTIFACT_DIR`을 설정하고 저장소 루트에서 `node apps/pdfit/tests/viewer-outline-scroll-browser.mjs`를 실행한다.
2. 목차를 처음 열면 맨 위가 보인다. 45번째 항목까지 스크롤한 뒤 X로 닫고 다시 열면 45번째 항목이 같은 높이에 표시된다.
3. 75번째 항목까지 더 내려가서 Escape로 닫고 다시 연다. 이번에도 닫기 전 위치로 돌아온다.
4. 페이지를 새로고침하고 다시 열면 첫 항목부터 보인다.

## 화면 요소와 증거

`viewer-outline-open`으로 `Table of contents` 대화상자를 연다. `pdf-outline-list` 안에서 이름으로 항목을 찾고, 대화상자의 `Close` 버튼으로 닫는다. 각 항목의 목록 내 높이, 스크롤 위치, 브라우저 오류를 `results.json`에 남긴다. 화면 캡처와 Playwright 추적 파일을 함께 저장한다.
