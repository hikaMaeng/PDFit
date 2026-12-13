# Free 책 공유 시험 보고

2026-12-14 KST. 기능 리비전 `b274df3c`. 격리 Compose 프로젝트 `pdfit-book-sharing-check`를 `npm run deploy:standalone`으로 올렸다. `http://127.0.0.1:15296`에 접속했고 컨테이너 상태는 `healthy`였다.

## 실제 Google Chrome

| 시험 | 관찰 |
| --- | --- |
| 단건 공유 | Browser Use로 두 Chrome 프로필의 시험 계정을 사용했다. 보낸 계정에서 `Sample.pdf`를 선택하자 받는 계정의 **받은 책**에 나타났다. |
| PDF 열기와 읽기 위치 | 받는 계정에서 PDF의 본문을 표시했다. 2쪽으로 이동해 다시 열었고 렌더링 뒤 페이지 입력란에 2가 나타났다. |
| 태그 공유 시점 | `share-check`가 붙은 `Tagged.pdf`를 공유했다. 공유 뒤 `Later.pdf`에 같은 태그를 붙여도 받는 계정에 나타나지 않았다. |
| 접근과 공유 취소 | 공유 대상이 아닌 계정은 `Sample.pdf` 주소를 열지 못했다. `Tagged.pdf` 공유를 취소한 뒤 받는 목록에서 사라졌고 기존 주소에서도 열기가 거절됐다. |
| 동일 PDF 업로드 | Chrome 확장 프로그램의 로컬 파일 접근 설정으로 파일 선택이 거절됐다. 브라우저 업로드 시나리오는 미실행이다. |

Chrome 화면은 `test/20261214/free-book-sharing/received-books.jpg`와 `shared-reader-page-2.jpg`에 저장했다.

## 빌드와 PostgreSQL

- `npm run build:pdfit`과 `npm run verify:pdfit` 통과.
- `book-sharing.test.mjs`와 `isolation.test.mjs` 합계 3건 통과. PostgreSQL 17에서 동시 공유, 계정 간 접근 차단, 원본 교체 후 공유본 보존, 동일 파일 업로드의 읽기 위치 승계와 재업로드 생략을 확인했다.
- `verify:import-boundaries`는 기존 `study-comic/batch.ts`의 `outlines/preface.js` 참조를 위반으로 보고했다.

## 운영 배포

`main`에 기능을 푸시한 뒤 `npm run deploy:standalone`으로 운영 이미지를 빌드했다. 기존 컨테이너의 CIFS 스레드가 커널에서 대기 중이었다. Docker가 강제 종료 후에도 종료 이벤트를 받지 못해 새 컨테이너는 `Created`에 머물렀다. 로컬 15203과 공개 HTTPS의 헬스 응답은 시간 초과였다. 다른 운영 서비스도 사용하는 Docker Desktop의 재시작은 승인 대기 상태다.

운영 Chrome 재확인은 사용자가 브라우저 조작을 중단한 뒤 미실행으로 남겼다.
