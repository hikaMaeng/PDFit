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

측정값과 캡처는 `test/20261213/free-drive-sidebar/`에 남겼다.

## 빌드와 격리 통합 시험

Free 빌드, Free 산출물 검사, 패키지 경계 검사를 통과했다. PostgreSQL 17 시험 환경에서 기존 Drive 통합 시험 3건을 모두 통과했다.
