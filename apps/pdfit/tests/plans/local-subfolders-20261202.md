# 로컬 서재의 하위 폴더 시험

## 환경

2026-12-02 작성. Windows에서 Docker Free와 Chromium을 사용한다. 격리 시험에서는 별도 포트, PostgreSQL 볼륨, 서재 경로를 사용한다. 운영 Free에서도 시험용 폴더만 생성하고 종료 시 정리하도록 스크립트를 구성했다.

## 절차와 예상 결과

1. 격리 서재에 `Root book.pdf`, `Seed parent/Parent book.pdf`, `Seed parent/Seed child/Child book.pdf`, `Seed parent/Seed child/Too deep/Deep-only book.pdf`, `Second parent/Seed child/Second child book.pdf`와 빈 `Seed parent/Empty child`를 둔다. `POST /api/folders/refresh` 후 폴더별 직접 PDF 수와 빈 폴더, 두 부모 아래의 동명 폴더를 확인한다. `Too deep`과 그 PDF는 색인 범위 밖이다.
2. 브라우저에서 새 최상위 폴더 본문의 **Create folder**를 눌러 공백과 한글, `#`이 들어간 하위 폴더를 만든다. 본문의 폴더 링크와 사이드바 행의 들여쓰기 및 선택 상태를 확인한다. 하위 폴더에 들어가면 부모 링크가 보이며, 다시 그 아래에 폴더를 만드는 API 요청은 `400`을 반환해야 한다.
3. 하위 폴더에 PDF를 업로드하고 파일 바이트, 읽던 위치와 즐겨찾기를 기록한다. 하위 폴더와 부모의 이름을 차례로 바꿔도 새 경로에서 같은 데이터가 조회되어야 한다.
4. `result.json`에서 API와 브라우저 결과, 오류를 확인한다. `parent.png`에는 하위 폴더 목록과 사이드바가, `child.png`에는 부모 이동 링크와 선택된 하위 폴더가 보여야 한다.

본문은 `main`과 역할로 범위를 좁힌다. 폴더는 이름이 `Folders`인 목록의 링크를, 사이드바는 `lnb-folder-row`의 정확한 문자열과 `aria-current="page"`를 쓴다. 실제 들여쓰기는 두 폴더 이름의 화면 좌표를 비교한다.

## 실행

```powershell
$env:PDFIT_TEST_BASE_URL='http://127.0.0.1:15213'
$env:PDFIT_TEST_SEEDED_SUBFOLDERS='1'
$env:PDFIT_TEST_RUN='test/20261202/local-subfolders/isolated'
node apps/pdfit/tests/local-subfolders-browser.mjs
```

운영 Free에서 재실행할 때는 기본 포트 `15203`을 사용하고 `PDFIT_TEST_SEEDED_SUBFOLDERS`를 비운다. 시험은 [브라우저 스크립트](../local-subfolders-browser.mjs)에서 실행한다.
