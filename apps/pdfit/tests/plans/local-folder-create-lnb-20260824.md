# 로컬 폴더 생성과 왼쪽 메뉴 검증

## 실행 환경

기존 계획 작성일은 2026-08-24다. 검증 대상은 Windows에서 `npm run deploy:standalone`으로 실행한 Free Docker 서비스다. 기본 URL은 `http://127.0.0.1:15203`이며, 격리 포트는 `PDFIT_TEST_BASE_URL`로 지정한다. 컨테이너가 healthy이고 테스트 폴더를 만들 수 있는 서재가 마운트되어 있어야 한다.

## 절차와 합격 기준

1. 영어 데스크톱에서 폴더 섹션을 접고 만들기 창을 연다. 빈 이름이나 취소로는 요청이 전송되지 않아야 한다.
2. 특수문자와 한글이 섞인 이름을 Enter로 제출한다. POST를 지연하는 동안 만들기 창과 기존 URL이 유지되어야 한다.
3. POST를 허용하고 같은 탭의 후속 GET은 보류한다. 응답의 이름으로 폴더 페이지가 열리고 왼쪽 메뉴가 펼쳐져 선택 행까지 스크롤하는지 확인한다. 0개 행은 다른 탭의 SSE와 즉시 조회한 API에도 보여야 한다.
4. 중복 이름과 경로 구분자가 포함된 이름을 제출한다. 오류 뒤 이름을 고쳐 만들고, 새로고침 후 두 행의 이름이 그대로인지 확인한다. 같은 이름으로 동시에 요청한 두 건은 하나만 성공해야 한다.
5. `PDFIT_TEST_FIXTURE_PDF`가 설정되어 있으면 임시 폴더에 PDF를 올린다. 이동 창에서 첫 폴더를 선택하고 취소한다. 제목 검색 결과의 폴더 위치, 뷰어 경로, 클립 모음의 문서별 보기에서 두 번째 폴더의 이름을 확인한다. 클립은 브라우저에서 API 응답만 모의한다.
6. 한국어 모바일에서 기존 폴더와 새 폴더를 연다. 모바일 메뉴에서 생성한 폴더도 다시 연 메뉴에 보여야 한다.
7. 기본 번역 모델 설정을 브라우저에서 모의하고 `/api/settings/translations` 요청이 없는지 확인한다. 브라우저의 처리되지 않은 예외와 종료 후 남은 임시 폴더도 없어야 한다.

## 실행과 증거

- `node apps/pdfit/tests/local-folder-create-lnb.mjs`. `PDFIT_TEST_CHANNEL=chrome`으로 설치된 Chrome을 사용한다.
- `node --test packages/pdfit/tests/folders-offline-volume.test.mjs packages/pdfit/tests/library-volume-guard.test.mjs`. 디스크 읽기 지연과 이름 검증은 이 시험에서 재현한다.
- Playwright는 `lnb-folders-section`, `lnb-folder-row`, `create-folder-button`, `folder-destination-list`를 쓴다. 창은 `dialog`, 이름 입력은 라벨 또는 `textbox`로 찾는다.
- `PDFIT_TEST_RUN`에 결과 JSON과 왼쪽 메뉴 캡처를 저장한다. Docker `/health` 응답과 컨테이너 로그의 생성·삭제 상태를 남긴다.
