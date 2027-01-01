# 뷰어 찾아보기 제거 시험

2027년 1월 1일. [이 책에서 검색 시험](../plans/viewer-book-search-20261129.md) 중 도구 모음과 페이지 이동을 확인했다.

## 데이터와 명령

- [PostgreSQL 시험](../../../../packages/pdfit/tests/content-search.test.mjs)에서 새 계정 스키마에 `book_indexes`가 없었다. 이전 구조의 테이블에 한 행을 넣고 스키마를 두 번 갱신했다. 두 번 모두 테이블이 사라진 상태였고, 저장된 OCR에서 `keyword`를 검색하면 대상 도서 한 권만 나왔다.
- [봇 시험](../../../../packages/pdfit-bot2/tests/actions.test.mjs)에서 조회·저장·초기화·가져오기·필터 명령 5개가 도구 목록에 없었다. 패널 열기와 상태 조회는 찾아보기를 거절하고 검색을 허용했다. 서재 태그 인덱스 명령은 남았다.
- 캐시를 쓰지 않는 경로를 검사할 때 목차 API를 잘못 넣어 첫 단위 시험 한 건이 실패했다. 책 본문 검색 경로로 바꾼 뒤 같은 검사를 통과했다.

## 검증 범위

독립 작업 트리의 `1bb08f23`에서 PostgreSQL 17.12 통합 시험 149건과 단위 시험 694건이 통과했다. 단위 시험 중 77건은 건너뛰었다. 로컬 기록은 `test/20270101/viewer-search-01a2d148/isolated-checks.log`에 있다. 운영 배포와 운영 DB 스키마 변경은 실행하지 않았다.

## 통합 후 Chrome 확인

Scan 변경을 합친 `b407515a`에서 `node scripts/dev-finish.mjs`와 `--check`가 모두 `DEV_VERIFIED`를 반환했다. PostgreSQL 통합 시험은 149건 전부 통과했다. 단위 시험은 689건 통과, 77건 건너뜀, 실패 0건이다. 시험용 PostgreSQL 컨테이너는 남지 않았다.

빌드한 서버에서 `createPdfitMetadataRouterMounts`를 호출해 등록 경로 11개를 확인했다. `/api/search`, `/api/outlines`, `/api/tags`가 남았고 `/api/book-index`는 없었다. 로컬 기록은 같은 폴더의 `main-checks.log`, `mounts.json`, `chrome.json`에 있다.

Scan 시험 보고서만 추가한 `239200ab`에서 `npm run dev`로 서버를 다시 시작했다. Browser Use로 실제 Google Chrome 탭에서 [생성형 AI의 구조.pdf](http://127.0.0.1:15293/viewer/AI/생성형%20AI의%20구조.pdf)를 열었다.

| 조작 | 화면에서 확인한 결과 |
| --- | --- |
| 도구 모음 확인 | Search, Display, Image, Comments, bot, Scan, Contents, Pages, Download 순서다. Index 버튼은 없다. |
| Scan 열기 | Text, 낭독, 요약, 번역 탭이 보인다. |
| 목차에서 ‘머리말’ 확인 후 같은 단어로 검색 | 목차와 검색 결과 모두 ‘옮긴이 머리말’ 13쪽, ‘머리말’ 15쪽이다. |
| 페이지 OCR 탭에서 13쪽 선택 | 9·13·15·16쪽이 나왔다. 선택 후 검색 창이 닫히고 WebGPU로 13쪽을 표시했다. |
| 읽던 쪽으로 복귀 후 새로고침 | 132쪽 중 118쪽이 열렸다. Index 버튼은 다시 나타나지 않았다. |

Chrome 콘솔 오류는 없었다. 브라우저 도구에서 네트워크 기록을 제공하지 않아 개별 요청 상태는 확인하지 못했다. 검증 탭을 닫고 개발 서버를 종료했다.
