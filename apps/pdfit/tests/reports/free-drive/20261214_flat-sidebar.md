# Free Drive 사이드바 폴더 단계 시험

2026-12-14 KST. [시험 계획](../../plans/free-drive-20261202.md#sidebar-folder-depth)

## 격리 Chrome

Browser Use로 `http://127.0.0.1:49374/test/library`를 열었다. 색인 뒤 사이드바에서 등록 폴더 `Shared name`과 계정 이메일이 사라졌다. `Empty`, `Nested`, 일반 폴더 `Local books`의 이름은 모두 24px에서 시작했다. `Level two`와 `Local subfolder`는 41px에서 시작했고 왼쪽 테두리는 각각 1px이었다. 행 높이는 모두 약 34.3px였다.

`Level two`를 연 뒤 새로고침해 펼침 상태와 선택 표시가 복원되는 것을 확인했다. `Nested`를 접었다가 다시 펼쳤다. 하위 폴더가 없는 `Second folder`를 열어 `Outside.pdf`를 확인했다. **Drive 추가**에서 `Shared name`을 눌러 등록 폴더를 열었다.

측정값은 `test/20261214/free-drive-flat-sidebar/fixture-results.json`에 있다.

## 빌드와 통합 시험

Free 빌드와 PostgreSQL 17 환경의 Drive 통합 시험 3건을 통과했다. `verify:import-boundaries`는 작업 시작 리비전 `b03a15f7`에도 있는 만화 배치 프로토콜의 `../../outlines/preface.js` 가져오기를 보고했다. 별도 모노레포 검사에서도 기존 저장소 구조와 로컬 시험 아카이브를 지적했다.

```text
check name=pair:pdfit status=violation detail=missing-packages/pdfit_domain
check name=exact-versions status=violation detail=non-exact-version-ranges
check name=protocol-structure status=violation detail=protocol-folder-shape
```
