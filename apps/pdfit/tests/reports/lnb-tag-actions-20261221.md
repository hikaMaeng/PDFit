# 왼쪽 메뉴의 태그와 폴더 버튼

2026년 12월 21일에 [시험 계획](../plans/lnb-tag-actions-20261221.md)에 따라 [Free의 태그 화면](https://pdfit.neurondev.net/tag/AI%20agent)을 Google Chrome 확장 Browser Use로 확인했다.

## 배포 전

마우스를 메뉴 밖에 둬도 폴더의 네 버튼과 선택한 태그의 공유·수정 버튼이 보였다. 폴더 버튼에는 숨김 조건이 없었다. 공유·수정 버튼은 태그 이름이 현재 주소의 태그와 일치하면 불투명도가 0.8로 고정됐다.

## Free 배포 후

`main`의 `9ada02b9`를 `npm run deploy:standalone`으로 배포했다. Docker에서 `pdfit-pdfit-1`은 `healthy`였다. Chrome에서 운영 도메인과 `http://127.0.0.1:15203`의 `/health`가 모두 `ok: true`로 응답했다.

| 조작 | Chrome에서 확인한 결과 |
| --- | --- |
| 선택한 태그 화면을 새로고침한 뒤 이름 클릭 | 선택 표시와 책 13권의 개수는 그대로였다. 공유·수정 버튼은 보이지 않았다. |
| 폴더 이름에서 오른쪽으로 이동 | 폴더에만 수정, 위로 이동, 아래로 이동, 삭제 버튼이 나타났다. 첫 폴더의 위로 이동은 비활성 상태였다. |
| 선택한 태그와 바로 위 태그의 오른쪽을 번갈아 가리킴 | 마우스가 있는 행에만 버튼이 보였다. 이름과 개수는 움직이지 않았다. |
| 태그 이름에서 Tab을 다섯 번 누름 | 폴더에서 제거, 공유, 수정, 삭제를 거쳐 다음 태그로 넘어가자 이전 행의 버튼이 사라졌다. |
| 폴더 이름에서 Tab과 Enter를 누른 뒤 Esc로 닫음 | 폴더 편집 창이 열렸고 취소 후 수정 버튼으로 포커스가 돌아왔다. |

Chrome 콘솔에서 오류를 발견하지 못했다. 호버를 지원하지 않는 기기는 실증하지 못했고 `@media (hover: none)` 규칙만 확인했다.
화면 캡처와 키보드 이동 기록(`tab-focus.json`)은 로컬 `test/20261221/lnb-tag-actions/`에 보관했다.

## 빌드와 격리 시험

- `npm run build:pdfit`, `npm run verify:pdfit`, 릴리스 계약 검사 통과
- `tag-editing.test.mjs`와 `tag-folders.test.mjs`의 7건 통과. PostgreSQL 17 시험 컨테이너 한 개는 시험 직후 제거했다.
- `npm run verify:repo`는 Free 0.6.0과 Pro 0.4.32의 버전 비교에서 중단됐다. Pro 앱과 도메인 저장소의 원격 `main`도 각각 0.4.32였다.
