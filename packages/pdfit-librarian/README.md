# 사서 (`@pdfit/librarian`)

PDFit 서재 화면의 봇이다. 화면에서는 **사서**로 표시한다. 뷰어의 봇([Bot2](../pdfit-bot2/README.md))과는 패키지, API, 저장 테이블, 지시문, 도구를 모두 따로 쓴다. 설계는 [본체 봇 설계](../../docs/16-library-agent-design.md)에 있다.

| 항목 | 값 |
| --- | --- |
| API | `/api/librarian` |
| 저장 테이블 | `pdfit_librarian_sessions`, `pdfit_librarian_turns`, `pdfit_librarian_assets`. 처음 쓸 때 만든다 |
| 화면 | 서재의 오른쪽 아래 버튼(`library-bot-toggle`). 앱이 넘긴 팝업 틀에 그린다 |
| 답변 링크 | 다크 모드에서 새 링크는 밝은 파란색, 방문한 링크는 연보라색으로 표시한다. 두 색 모두 밑줄을 유지한다 |
| 모델 | 계정의 기본 LLM. 앱이 `complete` 함수로 넘긴다 |

## 후속 질문의 화면 정보

사서는 같은 대화에서 서재 위치와 날짜가 그대로면 직전 화면 정보를 가리키는 짧은 문장만 덧붙인다. 탭 ID는 명령을 전달할 때만 쓰고 모델에 보내지 않는다. 대화가 길어져 앞부분을 덜어 내면 남은 첫 질문에 화면 정보를 다시 넣는다. 서재 요약은 대화를 시작할 때만 붙인다.

## 질문에 파일 첨부

질문 입력창에 이미지를 붙여넣거나 클립 버튼으로 고른다. 입력창 위의 썸네일을 누르면 크게 보인다. ×를 누르면 첨부 목록에서 빠진다. 이미지만 보내도 된다.

PNG, JPEG, WebP 형식을 지원한다. 한 번에 3장까지, 파일당 3MB가 한도다. 붙여넣은 이미지가 이보다 크면 브라우저가 크기와 용량을 줄인다.

전송한 이미지는 계정별 대화에 저장한다. 대화를 다시 열면 질문 바로 위에 썸네일이 나온다. PDF는 아이콘과 파일명으로 표시하며 대화에는 파일명과 크기만 저장한다.

## 질문과 답변 복사

질문 말풍선 오른쪽 아래의 복사 버튼을 누르면 질문이 클립보드에 들어간다. 사서가 답변을 마치면 답변 아래에 복사 버튼이 나타난다. 답변은 줄바꿈과 마크다운을 유지하며 작업 목록과 모델 호출 기록은 복사하지 않는다.

## 실행 중단과 복구

사서는 처리 중에 20초마다 DB 기한을 90초 뒤로 연장한다. 대화 목록이나 기록을 열어도 다른 서버의 요청은 그대로 유지된다. 라우터가 시작할 때와 이후 15초마다 기한이 지난 작업을 정리한다. 기한이 지나면 원래 실행자도 결과를 저장할 수 없다.

브라우저에서 명령을 시작하기 전인지 결과를 기다리던 중인지 구분해 안내한다. 서재 코멘트는 명령 ID와 참조 도서, 본문으로 저장 여부를 확인한다. 뒤늦게 확인한 코멘트는 완료로 표시하고 종료한 요청은 다시 실행하지 않는다.

## 웹 검색

“달의 공전 주기는 얼마야?”처럼 일반 상식이나 최신 정보를 물으면 봇이 `search_web`으로 DuckDuckGo를 조회할 수 있다. 질문에 ‘웹 검색’을 덧붙일 필요는 없다. 웹에서 찾은 근거는 답변의 출처 링크로, 책에서 찾은 근거는 PDF 쪽 번호로 구분한다.

검색어는 최대 256자다. 모델이 검색어를 바꿔 쓰면 서버는 이번 질문에서 찾은 단어만 DuckDuckGo에 보낸다. 책 본문이나 이전 대화에서만 나온 말은 전송하지 않는다. 검색어에 개인 정보를 넣지 않는다. 서재에 있는 책만 찾으려면 “내 서재에서만 찾아줘”라고 요청한다.

## 구성

| 경로 | 맡은 일 |
| --- | --- |
| `src/common/actions.ts` | 서재에서 할 수 있는 액션 151개의 ID, 설명, 인수 규격 |
| `src/common/protocol/librarian/` | 화면과 서버의 통신 규약, 책 쪽 링크 |
| `src/front/` | 대화 화면, 승인 카드, 브라우저에서 액션을 실행하는 코드 |
| `src/server/` | 에이전트 루프, 도구, 주제 조사, 대화와 작업 저장 |
| `src/server/catalog.ts` | 서가를 읽는 인터페이스. 구현은 앱의 `server/services/librarianCatalog.ts` |

패키지는 `@pdfit/`로 시작하는 다른 패키지를 import하지 않는다. `scripts/check-boundaries.mjs`가 검사한다.

## 도구

| 종류 | 도구 |
| --- | --- |
| 직접 액션 29개 | 찾기, 책과 폴더, 여러 권 변경, 태그와 태그 폴더, 저장된 쪽 읽기, Drive 목록, 학습 달력 월 보기, 기본 모델 조회. 목록은 `src/server/tools.ts`의 `direct` |
| 서가 | `shelf_status`, `select_books`, `book_card` |
| 주제 조사 | `research_topic`, `book_evidence` |
| 그 밖 | `discover_actions`, `execute_action`, `create_quiz`, `create_diagram`, `generate_image`, `speak` |

`research_topic`은 제목, 목차, 저장된 쪽 글자, 태그, 의미 검색의 결과를 책 단위로 묶어 12권까지 돌려준다. `book_evidence`는 책 한 권을 별도 모델 요청으로 읽는다. 모델이 낸 인용 가운데 인용한 쪽의 글자에 실제로 있는 것만 남긴다.

## 승인

삭제, 공유, 학습 배치 시작, MCP 서버 등록처럼 되돌리기 어려운 액션과 `library.bulk_change`는 화면에 승인 카드를 띄운다. 승인 전에는 실행 시작을 서버에 알리지 않는다. 거절하면 영수증에 `declined`를 담고, 서버는 같은 액션을 그 요청에서 다시 내보내지 않는다. 대상은 `src/front/actions.ts`의 `confirmationActions`다.

서버가 거절하는 변경은 둘 더 있다.

- 결과를 확인하지 못한 변경과 같은 변경
- 태그 붙이고 떼기, 이동, 삭제, 즐겨찾기를 한 권 도구로 두 번째 책에 하는 것. 모델에게 `library.bulk_change`를 쓰라고 알린다

## 한 요청의 한도

모델 호출 24회, 작업 100개다. 일괄 변경은 한 번에 100권까지 받는다. `discover_actions`만 네 번 이어지면 더 찾지 않게 한다. 모델 요청에 출력 토큰 상한은 넣지 않는다.

## 화면 조작을 더할 때

서재에서 사람이 할 수 있는 일을 더하거나 바꾸면 `src/common/actions.ts`, `src/front/actions.ts`, 시험을 같은 작업에서 고친다. 뷰어에서도 같은 조작을 할 수 있으면 Bot2의 액션도 따로 고친다.

## 시험

| 명령 | 내용 |
| --- | --- |
| `npm run test:librarian` | 규약, 서버 도구, 브라우저 실행기 |
| `npm run test:librarian:db` | 임시 PostgreSQL로 대화 흐름 확인(Docker 필요). 서가 조회 SQL 시험은 `apps/pdfit/tests/librarian-catalog.test.mjs`이며 `npm run test:integration`에서 돈다 |
| `node packages/pdfit-librarian/tests/model-eval.mjs` | 실제 모델과 모의 서가로 과제 8개를 실행. `LLM_URL`, `LLM_MODEL`, `LLM_HEADERS`를 준다 |

실제 화면의 인수 시험은 [계획](../../apps/pdfit/tests/plans/librarian-20261226.md)에 있다.
