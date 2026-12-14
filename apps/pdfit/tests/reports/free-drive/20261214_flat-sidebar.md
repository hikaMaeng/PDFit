# Free Drive 사이드바 폴더 단계 시험

2026-12-14 KST. [시험 계획](../../plans/free-drive-20261202.md#sidebar-folder-depth)

## 격리 Chrome

Browser Use로 `http://127.0.0.1:49374/test/library`를 열었다. 색인 뒤 사이드바에서 등록 폴더 `Shared name`과 계정 이메일이 사라졌다. `Empty`, `Nested`, 일반 폴더 `Local books`의 이름은 모두 24px에서 시작했다. `Level two`와 `Local subfolder`는 41px에서 시작했고 왼쪽 테두리는 각각 1px이었다. 행 높이는 모두 약 34.3px였다.

`Level two`를 연 뒤 새로고침해 펼침 상태와 선택 표시가 복원되는 것을 확인했다. `Nested`를 접었다가 다시 펼쳤다. 하위 폴더가 없는 `Second folder`를 열어 `Outside.pdf`를 확인했다. **Drive 추가**에서 `Shared name`을 눌러 등록 폴더를 열었다.

측정값은 `test/20261214/free-drive-flat-sidebar/fixture-results.json`에 있다.

## 빌드와 통합 시험

Free 빌드, `verify:pdfit`, PostgreSQL 17 환경의 Drive 통합 시험 3건을 통과했다. `verify:import-boundaries`는 작업 시작 리비전 `b03a15f7`에도 있는 만화 배치 프로토콜의 `../../outlines/preface.js` 가져오기를 보고했다. 별도 모노레포 검사에서도 기존 저장소 구조와 로컬 시험 아카이브를 지적했다.

```text
check name=pair:pdfit status=violation detail=missing-packages/pdfit_domain
check name=exact-versions status=violation detail=non-exact-version-ranges
check name=protocol-structure status=violation detail=protocol-folder-shape
```

## 운영 Free 배포와 확인

`origin/main`의 `00490ac3`을 `npm run deploy:standalone`으로 배포했다. `pdfit-pdfit-1`은 `healthy`였고 컨테이너에서 서재 경로를 읽었다. Chrome에서 `https://pdfit.neurondev.net/health`의 `ok` 값이 `true`임을 확인했다.

운영 사이드바에서 등록 폴더 `이북`과 이메일로 구성된 Drive 행이 사라졌다. Drive 폴더 13개가 일반 폴더와 같은 단계에 나왔다. **01 AI 기초·수학**의 이름 시작점은 41px에서 24px로 옮겨졌고 일반 폴더의 24px와 일치했다. 폴더를 열어 선택 표시와 본문 제목을 확인했다. Chrome 콘솔 오류는 0건이었다. `test/20261214/free-drive-flat-sidebar/`에 `published-results.json`과 `published-sidebar.jpg`를 저장했다.

시험 서버를 종료하고 임시 파일과 PostgreSQL 컨테이너 `pdfit-drive-flat-20261214`를 제거했다. 임시 작업 트리와 브랜치는 각각 0개였다.
