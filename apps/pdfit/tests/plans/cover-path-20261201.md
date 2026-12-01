# PDF 경로 변경과 지정 표지

2026-12-01 작성. PDFit Free에서 파일명 변경, 파일 이동, 폴더 이름 변경 후에 같은 지정 표지를 표시하는지 확인한다. PDF나 폴더를 지운 뒤 같은 경로를 다시 만들면 새 PDF의 첫 페이지를 표시해야 한다.

## 통합 시험

1. 임시 PostgreSQL 17의 연결 문자열을 `PDFIT_TEST_DATABASE_URL`에 지정한다. `npm run build:pdfit`을 실행한다.
2. `node --test --test-concurrency=1 packages/pdfit/tests/library-file-operations.test.mjs packages/pdfit/tests/real-covers.test.mjs packages/pdfit/tests/background-tasks.test.mjs packages/pdfit/tests/folders-offline-volume.test.mjs packages/pdfit/tests/content-search.test.mjs`를 실행한다.
3. 파일명 변경 직후 워커가 멈춰 있어도 새 경로에서 표지 원본 바이트를 반환해야 한다. 저장된 목차 검색과 페이지 OCR 검색도 새 이름에서 동작해야 한다. 기존 DB의 외래 키를 재현한 스키마를 먼저 마이그레이션한다.
4. SMB 오류로 이동이 지연된 동안에도 새 경로에서 같은 표지를 반환해야 한다. 스케줄러를 다시 시작한 뒤 파일과 표지의 경로를 확인한다. 폴더 이름 변경에서는 목록, 태그, 목차와 표지를 확인한다. 삭제가 끝나면 표지 저장소와 API에서 이전 항목이 사라져야 한다.

## Chrome 시나리오

Free 컨테이너를 띄우고 `/health`가 200인지 확인한다. `PDFIT_TEST_ORIGIN=http://127.0.0.1:15203` 및 `PDFIT_TEST_ARTIFACT_DIR=test/20261201/<실행시각>_headless-browser-test`를 지정하고 `node apps/pdfit/tests/cover-path-browser.mjs`를 실행한다. 시험 폴더는 실행마다 생성하며 끝날 때 지운다.

1. 시험 PDF를 올리고 PNG를 지정 표지로 저장한다. 표지 보기에서 이미지가 표시되는지 확인한다.
2. 카드 메뉴에서 파일 이름을 바꾸고 다른 폴더로 옮긴다. 그 폴더 이름도 바꾼 뒤 페이지를 새로고침한다. 각 단계에서 보이는 이미지의 바이트가 지정한 PNG와 같고 주소에는 `c=`가 있어야 한다.
3. PDF를 지우고 같은 경로에 다시 올린다. 지정 표지를 다시 저장한 뒤 폴더를 지우고 같은 경로를 재생성한다. 두 경우 모두 삭제한 표지 주소는 404를 반환하고 새 PDF는 첫 페이지를 표시해야 한다.

카드는 `pdf-cover-card` 안에서 파일명 링크로 구분한다. **파일 작업** 버튼, 메뉴 항목, 대화상자, **이동**과 **삭제** 버튼은 역할과 이름으로 찾는다. 폴더 이름 입력란은 `rename-folder-input` 안의 `textbox`, 표지 이미지는 `pdf-cover-thumbnail` 안의 `img`를 쓴다. 스크린샷, 썸네일 응답 코드, 페이지 예외를 저장한다.
