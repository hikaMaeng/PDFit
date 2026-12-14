# Free Drive 계정별 사이드바 시험

2026-12-14 KST. [시험 계획](../../plans/free-drive-20261202.md#sidebar-folder-depth)

## 격리 Chrome

Browser Use로 `http://127.0.0.1:55473/test/library`를 열었다. 첫 계정에 등록 폴더 두 개, 둘째 계정에 하나를 연결했다. 두 계정에 `Shared name`이라는 이름의 폴더가 있었다.

- 일반 **폴더**를 접어도 두 Drive 계정은 열린 채였다. 첫 계정을 접어도 둘째 계정 폴더는 계속 보였다.
- 일반 폴더와 두 Drive 계정의 섹션 버튼은 12px에서 시작했다. 일반 최상위 폴더와 두 등록 폴더의 이름은 24px, 일반 하위 폴더와 Drive의 `Nested`는 41px에서 시작했다. `Level two`는 57px에 표시됐다.
- `Level two`를 열고 새로고침해 선택 상태와 상위 폴더의 펼침 상태를 확인했다. 첫 계정에서 `Outside.pdf`, 둘째 계정에서 `Different.pdf`를 각각 열 수 있었다.
- 둘째 계정의 **Drive 폴더 등록**을 누르자 해당 계정의 입력란에 포커스가 갔다. 첫 계정의 **Drive 관리**를 누르자 관리 페이지에서 해당 계정이 맨 위에 나왔다.

계정별 펼침 상태와 좌표는 `test/20261214/free-drive-account-sections/fixture-results.json`에 있다.

## 빌드와 통합 시험

Free 빌드와 `verify:pdfit`을 통과했다. PostgreSQL 17 환경에서 Drive 통합 시험 3건이 통과했다. `verify:import-boundaries`는 작업 시작 리비전 `9b9f0700`에도 있던 만화 배치 프로토콜의 `../../outlines/preface.js` 가져오기를 보고했다.
