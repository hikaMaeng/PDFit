# 라이브러리 검색

## Tabs

사이드바에서 새 검색을 제출하면 `/search?q=`의 **제목** 탭이 먼저 열린다. Free에는 **목차**, **페이지 OCR**, **클립 OCR**, **클립 메모** 탭이 있다. 활성 탭이 자기 범위만 요청한다. 비활성 탭은 요청·건수 집계·PDF 읽기·OCR을 실행하지 않는다. 주소의 `scope`로 탭을 복원하며, 탭을 떠나면 브라우저 요청을 중단하고 늦게 온 응답을 버린다. 검색 결과에는 일치 문구, 문서, 폴더, 대상 페이지를 표시한다. 클립은 검색에 일치한 항목을 바로 열 수 있다.

## Indexes

| 탭 | 검색 단위와 원본 | 인덱스 및 갱신 |
| --- | --- | --- |
| 제목 | `books.filename`에서 확장자를 뺀 제목, `books.title_choseong` | 기존 NFC·대소문자 무시 부분 일치 / 공백 제거 초성 부분 일치. 목록 규모가 커지면 정규화한 제목·초성에 각각 `pg_trgm` GIN을 검토한다. 이때 `LIKE` 이스케이프, 영문·초성 혼합, 초성 1~2글자 일치를 보존한다. 짧은 검색어의 실행 계획과 쓰기 비용을 비교 후 적용한다. |
| 목차 | 저장한 목차의 항목 제목과 1부터 시작하는 페이지, `book_outlines.entries` | `book_outline_search`의 항목별 GIN. 기존 JSON 한 번 반영, 생성·갱신·비우기와 같은 트랜잭션에서 반영. 문서 크기·수정시각이 다른 목차와 판별된 과거 자동 페이지 번호 목차는 제외한다. |
| 페이지 OCR | 생성 완료된 텍스트 레이어 또는 OCR 결과의 페이지별 텍스트 | `book_page_ocr_search`의 페이지별 GIN. OCR 캐시 생성·재사용 시 반영. 첫 작업 계획 때 현 버전의 기존 JSON 캐시를 현재 도서 키와 대조해 복원한다. DB의 수정시각·크기와 맞는 경우에만 저장하고 파일 변경 또는 제거 시 무효화한다. 긴 결과의 인덱스는 페이지당 64,000 UTF-16 코드 단위까지 저장한다. |
| 클립 OCR | `bookmarks.ocr_text`와 클립 UUID, 페이지 | 완료 상태의 텍스트에 부분 GIN. OCR 저장과 결과 초기화·삭제를 DB 인덱스가 반영한다. |
| 클립 메모 | `bookmarks.comment`와 클립 UUID, 페이지 | 메모에 별도 부분 GIN. 메모 저장과 비우기·삭제를 DB 인덱스가 반영한다. |

본문 계열 첫 버전은 `pg_catalog.simple`과 NFC를 사용한다. 검색어를 단어로 나눠 한 목차 항목·페이지·클립에 모두 포함된 결과를 찾는다. 제목 탭의 부분 일치·초성은 제목에만 적용된다. 한국어 조사나 복합어를 나누는 품질은 현재 이미지의 `textsearch_ko`와 실제 한·영 혼합 문서의 정답 세트를 비교한 뒤 결정한다. 분석기를 바꾸면 조회와 인덱스를 같은 설정으로 전환한다. [PostgreSQL 17 인덱스](https://www.postgresql.org/docs/17/textsearch-indexes.html) · [텍스트 검색 함수](https://www.postgresql.org/docs/17/functions-textsearch.html) · [pg_trgm](https://www.postgresql.org/docs/17/pgtrgm.html)

검색은 순위·문서·페이지·레코드 키로 순서를 고정한다. 본문은 예시 문구를 최대 400자로 반환하고 상위 100건을 기본으로 표시한다. 한 건을 추가로 조회해 결과 상한 표시를 결정한다. 전체 건수는 제목 탭에서 제공한다.

### 저장된 쪽 목록과 전역 검색

`reader_blank_pages`는 OCR 결과의 출처가 `blank`인 쪽만 담는다. `ocr_page_cover`는 쪽 번호와 함께 원본 크기와 수정 시각을 저장한다. PostgreSQL이 행의 가시성을 확인할 수 있으면 본문 테이블을 다시 읽지 않고 쪽 목록을 돌려준다. 계정 스키마를 처음 갱신할 때 네 열의 종속성 통계를 수집한다.

서재 전체 OCR 검색은 열람 가능한 책에서 편집 중인 책을 먼저 제외한다. 이 목록을 쿼리 안에서 한 번 만들어 검색 후보와 결합한다. 한 권 안에서 검색할 때는 해당 책의 키만 검사한다.

## Rollout

1. Free의 PostgreSQL 초기화가 목차 투영과 필드별 인덱스를 준비한다. 기존 목차는 한 번 반영한다. 기존 OCR은 작업 스케줄러가 캐시를 재사용하며 초기 복원 중에는 이미 반영된 페이지부터 검색된다. 아직 OCR을 만들지 않은 페이지는 뷰어에서 읽은 후 검색할 수 있다.
2. 데이터 규모를 늘리기 전에 대표 검색어와 흔한 검색어에서 `EXPLAIN (ANALYZE, BUFFERS)`로 검색 계획, 탭별 p95와 버퍼 읽기, 인덱스 크기와 초기 구축 시간을 기록한다. 확대 배포에서 시작 시 DDL 잠금이 문제라면 기존 인덱스 구축은 `CREATE INDEX CONCURRENTLY`를 사용하는 운영 마이그레이션으로 옮긴다. 제목과 본문에서 한·영 혼합, 한글 조사·붙여쓰기, 1~2자 초성, 잘못 인식된 OCR을 비교한다.
3. Pro는 제목을 계정별 IndexedDB에서 검색하는 기존 경로를 사용한다. 본문 탭 도입 시에는 비공개 저장소에 인증된 계정·Drive 파일 ID를 기준으로 투영을 추가하고 계정 간 결과 격리를 검증한다. 도서 정보의 편집 제목을 제목 검색에 넣을 때는 해당 메타데이터와 파일명 검색의 우선순위 및 초성 재생성을 함께 정한다.

## Code and testing

- 조회 계약 · [search.ts](../src/server/routes/search.ts) · [ContentSearchScope](../src/common/protocol/search/index.ts)
- 인덱스와 쿼리 · [contentSearch.ts](../src/server/postgres/contentSearch.ts)
- 기존 OCR 복원 · [restorePageOcrSearchIndex](../src/server/ocr/pageOcrSearchIndex.ts) · [createOcrService](../src/server/ocr/ocrService.ts)
- 탭 전환 · [SearchPage](../src/front/pages/SearchPage.tsx) · [ContentSearchResults](../src/front/pages/ContentSearchResults.tsx)
- 검증 · [콘텐츠 검색 테스트 계획](../../../apps/pdfit/tests/plans/content-search-20261123.md)

## Search in the viewer

Free 뷰어 툴바에서 **Search**는 **Contents** 왼쪽에 있다. 검색어를 입력하거나 Enter를 누르면 열린 탭이 현재 책의 결과를 불러온다. 목차와 페이지 OCR은 현재 뷰어에서 해당 페이지로 이동한다. 페이지가 연결되지 않은 목차 항목을 누르면 목차 팝업이 열린다. 클립과 일반 코멘트는 선택한 항목을 팝업으로 연다. 봇 대화는 Bot 패널에서 저장한 세션을 불러온다.

`GET /api/search/book-content/:scope`는 `folder`, `filename`, `q`가 필요하다. 목차·페이지 OCR·클립 OCR·클립 메모는 라이브러리와 같은 전문 검색을 사용한다. 코멘트는 본문을 검색한다. 봇 대화는 세션 제목과 저장된 각 질문·답변을 검색해 가장 잘 일치한 문구를 세션마다 한 건 표시한다. 검색 결과는 폴더와 파일명이 모두 같은 책으로 제한한다. 페이지 OCR은 텍스트가 색인된 페이지를 조회한다.

의미 검색은 `POST /api/search/semantic/book`에 `book`과 `q`를 보낸다. 기본 임베딩 모델로 해당 책의 페이지 OCR·클립 OCR·클립 메모·코멘트 벡터를 비교한다. 봇 대화의 키워드 검색은 모델 연결 없이 저장된 대화를 조회한다.

- UI · [BookSearchDialog](../src/front/components/book-search/BookSearchDialog.tsx#BookSearchDialog) · [BookSearchResults](../src/front/components/book-search/BookSearchResults.tsx#BookSearchResults)
- 서버 · [createSearchRouter](../src/server/routes/search.ts#createSearchRouter) · [searchBookContent](../src/server/postgres/contentSearch.ts#searchBookContent) · [EmbeddingService](../src/server/embedding/service.ts#EmbeddingService)
- 브라우저 · [뷰어 검색 테스트 계획](../../../apps/pdfit/tests/plans/viewer-book-search-20261129.md)

## 의미 검색

Free의 의미 검색 탭은 페이지 OCR, 클립 OCR, 클립 메모, 일반 코멘트를 조회한다. 원문은 출처별 레코드와 페이지를 유지한다. 일반 코멘트의 링크는 책과 코멘트 UUID를 함께 확인한다. [검색 화면](../src/front/pages/semantic-search/Results.tsx#SemanticResults) · [API 계약](../src/common/protocol/embedding-search/index.ts)

OCR을 저장할 때 전체 원문과 검색용 본문이 같으면 `body`에 한 번만 저장하고 `body_is_full`을 켠다. 공백이나 길이 제한으로 두 값이 다르면 `embedding_body`에 원문을 남긴다. 기존 행은 그대로 읽는다. `embedding_body`가 NULL이고 `body_is_full`도 꺼져 있을 때만 부분 색인으로 취급한다. 페이지 본문을 문장·단어·유니코드 문자 경계에서 나누고 일부 문맥을 겹친다. 호환 서버의 입력 한도는 프리픽스와 여유분을 포함한 UTF-8 바이트 예산으로 보수적으로 적용한다. 원문 위치는 PostgreSQL 문자 단위로 기록한다. [OCR 저장](../src/server/postgres/contentSearch.ts#savePageOcrSearchText) · [청크 분할](../src/server/embedding/chunks.worker.ts#splitEmbeddingChunk)

기존 시간별 스케줄러가 변경 표식을 읽는다. PostgreSQL 큐에서 일감을 받아 `{ input: [...] }` 배열로 묶는다. 기본 임베딩의 동시 요청 수만큼 배열을 병렬 전송한다. 검색과 색인은 같은 요청 대기열을 쓴다. 대기 중인 사용자 검색을 먼저 보낸다. 배열 안의 텍스트 수는 모델 후보의 요청당 텍스트 수, 벡터 차원, 전송 예산으로 정한다. 원격 대기 중에는 공용 작업 슬롯을 반납한다. 새 모델 테이블의 원본 차원과 HNSW 차원이 같으면 `embedding` 열에 직접 HNSW 인덱스를 만든다. 차원이 다르거나 기존 테이블에 `hnsw` 열이 있으면 두 벡터를 모두 저장한다. HNSW 후보 중 현재 리비전의 청크를 골라 원본 차원으로 다시 정렬한다. [큐·테이블과 조회](../src/server/embedding/store.ts#EmbeddingStore) · [스케줄러 연결과 디스패치](../src/server/embedding/service.ts#EmbeddingService)

[Free 설정 계약](../../../apps/pdfit/docs/api.md#기본-ai-모델) · [통합 테스트 계획](../../../apps/pdfit/tests/plans/embedding-search-20261127.md)

### 처리 중 도래한 다음 주기

주기가 도래할 때 실행 중인 작업이나 활성 모델의 DB 대기열이 있으면 그 주기의 신규 등록을 건너뛴다. 재시도 시각을 기다리는 작업도 대기에 포함한다. 기존 대기열은 이어서 처리하며 비워진 뒤의 다음 주기에서 신규 작업을 등록한다. 공급자가 `429`를 반환하면 배경 색인의 재개 가능 시각을 DB에 남긴다. 작업 상태의 `skippedPeriods`는 현재 프로세스에서 건너뛴 주기 수다.

원문을 수정하면 최신 리비전을 기록하고 이전 리비전을 기다리는 프로필별 작업에 `needs_refresh`를 표시한다. 대기열을 갱신할 때는 이 표시가 있는 대기 작업만 부분 인덱스로 찾는다. 기존 대기 작업의 리비전은 신규 등록을 건너뛴 주기에도 갱신한다. 삽입된 문서와 처리 완료된 원문의 수정은 변경 기록에 남는다. 변경 기록을 확인한 위치도 DB에 남겨 앞쪽 레코드의 반복 수정으로 나중 레코드가 밀리지 않게 한다. 요청 직전과 결과를 저장할 때 리비전을 비교한다. 계속 바뀌는 원문은 최신 리비전의 색인이 끝날 때 검색에 나타난다. [중첩 주기 검증 계획](../../../apps/pdfit/tests/plans/embedding-rollover-20261128.md)

Book Bot은 같은 임베딩 모델과 큐를 쓴다. 현재 책 검색은 뷰어의 책을 대상으로 삼고 다른 책 검색은 제목이나 파일명으로 확인한 책 한 권을 대상으로 삼는다. PostgreSQL은 대상의 폴더와 파일명으로 원본 키를 모은다. 그 후보만 원본 차원 벡터로 비교해 원본별로 점수가 가장 높은 조각을 남긴다. [Bot 컨텍스트](book-bot.md#answer-context)
