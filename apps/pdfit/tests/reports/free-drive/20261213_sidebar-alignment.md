# Free Drive 사이드바 들여쓰기 시험

2026-12-13 KST. [시험 계획](../../plans/free-drive-20261202.md#sidebar-folder-depth)

## 격리 Chrome

Browser Use로 `http://127.0.0.1:61448/test/library`를 열었다. 사이드바에서 일반 폴더와 Drive 폴더 이름의 시작점을 CSS 픽셀로 측정했다.

| 행 | 일반 폴더 | Drive 폴더 |
| --- | ---: | ---: |
| 최상위 | 24px | 24px |
| 첫 하위 | 41px | 41px |
| 두 번째 하위 |  | 57px |

첫 하위 폴더의 펼침 버튼은 행 오른쪽에 있었다. 하위 항목이 없는 `Empty`와 펼침 버튼이 있는 `Nested`의 이름은 같은 위치에서 시작했다. `Nested`를 펼쳐 `Level two`를 열자 선택 표시와 본문의 `Level three`를 확인했다. 새로고침 뒤 선택한 가지가 다시 열린 상태였고 접기와 펼치기도 동작했다.

측정값은 `test/20261213/free-drive-sidebar/fixture-alignment.json`에 남겼다.

## 빌드와 격리 통합 시험

Free 빌드, Free 산출물 검사, 패키지 경계 검사를 통과했다. PostgreSQL 17 시험 환경에서 기존 Drive 통합 시험 3건을 모두 통과했다.

## 운영 Free 배포와 확인

`origin/main`의 `77162575`를 `npm run deploy:standalone`으로 배포했다. Docker Desktop이 재시작하는 동안 명령이 대기했다. 엔진이 응답한 뒤 서재 볼륨 검사, 이미지 빌드, 컨테이너 교체가 끝났다. `pdfit-pdfit-1`은 `healthy`였고 컨테이너 안에서 서재 경로를 읽을 수 있었다.

같은 Chrome 프로필에서 `https://pdfit.neurondev.net/health`의 `ok: true`를 확인했다. 운영 화면의 일반 폴더와 Drive 최상위 폴더는 모두 24px에서 시작했다. Drive의 첫 하위 폴더는 배포 전 82px에서 배포 후 41px로 이동했다. 펼침 버튼으로 목록을 접었다 펼친 뒤 **01 AI 기초·수학**을 열었다. 본문 제목과 사이드바 선택 표시가 일치했고 Chrome 콘솔 오류는 0건이었다.

운영 측정값과 화면 캡처는 `test/20261213/free-drive-sidebar/`의 `published-alignment.json`과 `published-sidebar.jpg`에 있다.

시험 서버를 종료하고 임시 파일을 지웠다. 임시 PostgreSQL 컨테이너 `pdfit-drive-align-20261213`과 배포 중 생성된 서재 볼륨 확인용 컨테이너가 남아 있지 않음을 확인했다. 이번 작업에서 제거한 임시 작업 트리와 브랜치는 각각 0개다.
