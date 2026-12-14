# Free Drive 계정별 사이드바 시험

2026-12-14 KST. [시험 계획](../../plans/free-drive-20261202.md#sidebar-folder-depth)

## 격리 Chrome

Browser Use로 `http://127.0.0.1:55473/test/library`를 열었다. 첫 계정에 등록 폴더 두 개, 둘째 계정에 하나를 연결했다. 두 계정에 `Shared name`이라는 이름의 폴더가 있었다.

- 일반 **폴더**를 접어도 두 Drive 계정은 열린 채였다. 첫 계정을 접어도 둘째 계정 폴더는 계속 보였다.
- 일반 폴더와 두 Drive 계정의 섹션 버튼은 12px에서 시작했다. 일반 최상위 폴더와 등록 폴더 이름은 24px에서 시작했다.
- `Level two`를 열고 새로고침해 선택 상태와 상위 폴더의 펼침 상태를 확인했다. 첫 계정의 `Second folder`에서 `Outside.pdf`, 둘째 계정의 `Shared name`에서 `Different.pdf` 링크를 찾았다.
- 둘째 계정의 **Drive 폴더 등록**을 누르자 해당 계정의 입력란에 포커스가 갔다. 첫 계정의 **Drive 관리**를 누르자 관리 페이지에서 해당 계정이 맨 위에 나왔다.

앞쪽 테두리를 뺀 빌드는 `http://127.0.0.1:53545/test/library`에서 검증했다. 일반 하위 폴더와 Drive의 `Nested` 이름이 40px에서 시작했고 한 단계 아래 `Level two`는 56px에서 시작했다. 세 행의 시작 테두리는 모두 0px이었다. `test/20261214/free-drive-account-sections/`에 초기 계정 검증값과 최종 좌표, 최종 격리 화면을 저장했다.

## 빌드와 통합 시험

Free 빌드와 `verify:pdfit`을 통과했다. PostgreSQL 17 환경에서 Drive 통합 시험 3건이 통과했다. `verify:import-boundaries`는 작업 시작 리비전 `9b9f0700`에도 있던 만화 배치 프로토콜의 `../../outlines/preface.js` 가져오기를 보고했다.

## 운영 Free 배포

`origin/main`의 `caa1bb2d`를 별도 작업 트리에서 `npm run deploy:standalone`으로 배포했다. 이 리비전에 계정별 사이드바 커밋 `e1a6c126`이 포함돼 있다. `pdfit-pdfit-1`은 `healthy`였고 컨테이너에서 운영 서재 경로를 읽었다.

Chrome에서 `https://pdfit.neurondev.net/health`의 `ok`를 확인했다. 운영 Drive 계정 행은 일반 **폴더** 섹션과 같은 위치에서 시작했다. 폴더 13개와 등록 폴더 열기·폴더 등록·Drive 관리 버튼 3개를 확인했다. 일반 폴더와 Drive 섹션을 따로 접었고 **01 AI 기초·수학**을 열어 선택 표시를 확인했다. 콘솔 오류는 0건이었다. `published-sidebar.jpg`와 `published-results.json`을 위 증거 폴더에 저장했다.

시험용 PostgreSQL 컨테이너 `pdfit-drive-accounts-20261214`와 `pdfit-drive-depth-20261214`, 임시 시험 파일, 배포 작업 트리 `F:/worktree/pdfit-drive-accounts/pdfit`를 제거했다. 제거한 브랜치는 0개다.
