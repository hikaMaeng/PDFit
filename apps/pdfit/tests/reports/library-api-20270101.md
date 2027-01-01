# 계정별 서재 API 시험 결과

2027년 1월 1일 Google Chrome에서 시험 토큰으로 폴더 목록을 조회한 뒤 토큰을 폐기했다. 12개 API 중 파일을 바꾸는 작업은 임시 PostgreSQL과 임시 폴더에서만 시험했다.

## 개발 서버

[시험 계획](../plans/library-api-20270101.md)에 따라 PDFit 0.7.14를 `npm run dev`로 시작했다. Chrome 확장에 연결한 Browser Use로 [설정의 API 탭](http://127.0.0.1:15293/settings?tab=api)을 열었다. 소유자 DB에 `npm run dev:schema`로 `library_api_tokens` 테이블을 추가했다.

| 동작 | 관찰 결과 |
| --- | --- |
| 토큰 발급 | 이름과 만료일이 목록에 나타났다. 원문을 닫으면 발급 폼으로 돌아갔다. |
| 연결 확인 | 발급한 토큰을 보내자 ‘폴더 목록 조회 성공’이 나타났다. |
| 폐기와 새로고침 | 폐기 확인창에 시험 토큰 이름이 보였다. 폐기 후 새로고침해도 활성 토큰은 0개였다. |
| 호출 예시 | PDF 업로드의 `files` 필드와 인증 헤더를 확인했다. 수정 빌드에서 표지의 바이너리 본문과 용량 제한을 확인했다. 계정 탭에서 API 탭으로 돌아오니 12개 항목이 보였다. |

관찰 기록은 로컬 `test/20270101/library-api-01a2d0c4/chrome.txt`에 있다. 토큰 원문은 기록하지 않았다. 개발 서버에서는 공유 기능이 꺼져 있어 `GET /book-sharing/library`가 404를 반환했다. 실제 서재의 PDF와 직접 올린 표지 파일은 변경하지 않았다.

## 자동 시험

첫 실행에서 잘못된 PDF를 거절한 직후 임시 파일 두 개가 남아 있었다. 임시 파일 정리가 끝난 뒤 응답하도록 고쳤다. 두 번째 릴리스 시험에서 단위 시험 698개가 통과했다. 단위 실행에서 건너뛴 항목은 77개다. Docker의 PostgreSQL 17.12에서 149개가 모두 통과했다.

`library-api.test.mjs`는 서명과 계정 불일치, 만료, 폐기, 설정 접근 거부를 검사했다. 한글 하위 폴더에서 PDF를 올리고 표지와 태그를 변경했다. 이름 변경과 이동 후 태그, 표지, 즐겨찾기, 등록 스캔 대기열이 새 파일에 연결됐고 삭제 후에는 모두 사라졌다. 변경 알림은 서버 이벤트 버스에서 확인했다. 다른 브라우저의 실시간 화면 갱신과 OCR 실행은 시험하지 않았다.

프런트엔드 타입 검사와 `verify:repo`, 다국어 검사는 통과했다. 별도 아키텍처 검사에서 기존 패키지명과 프로토콜 폴더 구조를 지적했다. 이 기능의 프로토콜은 `packages/pdfit/src/common/protocol/library-api/index.ts`에 있다.

```text
check name=pair:pdfit status=violation detail=missing-packages/pdfit_domain
check name=protocol-structure status=violation detail=protocol-folder-shape
```

개발 서버를 종료했다. 시험에 쓴 임시 컨테이너는 시험 종료 후 남지 않았다. 운영 배포는 하지 않았다.
