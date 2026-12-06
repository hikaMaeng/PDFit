# 책 카드 서점 링크 인수 시험

Free의 [서점 링크](../../docs/usage.md#bookstore-links)를 시험한다. 별도 Compose 프로젝트와 시험 서재에 `AI 엔지니어링.pdf`와 판매된 적 없는 고유 제목의 PDF를 준비한다. 임의 제목 중 한 권은 기존 등록 상태를 재현하고 서점 조회 기록을 비워 둔다.

1. 시험 서재에 PDF를 등록한다. 카드에 접근하기 전에 서버의 `bookstore-links` 처리 기록을 확인한다.
2. Chrome에서 표지 보기를 열고 아직 조회 기록이 없는 카드에 마우스를 올린다. 용량 아래 점선 아이콘이 나타났다가 조회 결과 없음인 회색 아이콘으로 바뀌어야 한다. 회색 아이콘에는 링크가 없어야 한다.
3. `AI 엔지니어링.pdf` 카드의 YES24와 교보문고 링크를 각각 열고 새 탭의 서점과 상품 제목을 대조한다. 원래 PDFit 탭은 카드 목록에 남아야 한다.
4. 카드 영역을 벗어났다가 다시 올리고 페이지를 새로 고친다. 저장된 결과가 같은 상태로 표시되어야 한다.

`pdf-cover-card` 안의 `pdf-cover-file-size`, `pdf-cover-bookstore-links`, `pdf-cover-bookstore-yes24`, `pdf-cover-bookstore-kyobo`를 사용한다. 상품 일치 시 아이콘은 링크 역할이다. 조회 대기와 일치 결과 없음은 접근 가능한 이름으로 구분한다.

`npm run test:integration`으로 기존 책의 지연 등록, 동시 큐 진입, 2개 워커 제한, 서버 재시작 뒤에도 유지되는 저장 상태를 검증한다. 화면 증거와 Docker 상태는 [Chrome 실증 테스트 절차](../../../../docs/08-verification-and-evidence.md#chrome-실증-테스트)에 따라 기록한다.
