# 본체 봇(사서) 설계

2026년 12월 25일에 쓴 초안이며 아직 구현하지 않았다. 문서에서는 본체 봇을 "사서"로 부른다. 화면에 쓸 이름은 정하지 않았다.

사서는 [뷰어 봇](bot2-design.md)의 실행 구조에서 시작한다. 패키지와 코드는 완전히 나눈다. 이후 두 봇의 발전 방향이 달라지므로 같은 코드가 보여도 합치지 않는다.

## 정의

사서는 서가 전체를 맡는다. 하는 일은 셋이다.

1. 서가를 돌본다. 분류, 중복, 빠진 정보처럼 책 여러 권에 걸친 상태를 살피고 정리한다.
2. 본체 화면에서 하는 일을 대신한다.
3. 한 주제를 서재 전체에서 찾아 여러 책을 아우르는 의견을 낸다.

책 한 권의 학습 내용을 가르치는 일은 뷰어 봇이 맡는다.

## 패키지 분리

사서는 새 workspace `packages/pdfit-librarian`(`@pdfit/librarian`)에 만든다. 이름은 가칭이다. 처음에 `packages/pdfit-bot2`의 소스와 시험을 복사하고 그 뒤로는 따로 고친다.

| 항목 | 뷰어 봇 | 사서 |
| --- | --- | --- |
| 패키지 | `@pdfit/bot2` | `@pdfit/librarian` |
| API 경로 | `/api/bot2` | `/api/librarian` |
| 저장 테이블 | `pdfit_bot2_*` | `pdfit_librarian_*` |
| 통신 규약, 액션 카탈로그, 실행기 | 각자 | 각자 |
| 화면 컴포넌트와 모델, 시험, 버전 | 각자 | 각자 |

지키는 규칙은 다음과 같다.

- 두 패키지는 서로 import하지 않는다. 둘이 함께 쓰는 봇 공용 패키지를 만들지 않는다.
- 인증, AI 모델 대기열, 검색, 서재 API는 PDFit 본체의 기능이다. 지금 Bot2처럼 `apps/pdfit`가 주입하고 봇 패키지는 `@pdfit/`로 시작하는 패키지를 import하지 않는다. [경계 검사](../packages/pdfit-bot2/scripts/check-boundaries.mjs)도 복사한다.
- 화면 조작을 바꾸면 그 화면을 맡은 봇의 액션을 고친다. 두 봇이 모두 할 수 있는 조작은 양쪽을 고친다.
- 한쪽에서 결함을 고치면 다른 쪽에도 있는지 확인하고 따로 고친다.

화면 진입점은 이미 나뉘어 있다. 서재(`serviceApp.tsx`)는 사서를, 뷰어(`viewerApp.tsx`)는 Bot2를 붙인다. 지금까지 서재에서 나눈 대화는 Bot2 테이블에 남고 사서의 목록에는 나오지 않는다.

새 패키지를 더할 때 함께 고칠 곳은 다음과 같다.

| 대상 | 파일 |
| --- | --- |
| Git 추적 | `.gitignore`. `packages/*`가 제외 대상이라 예외를 넣지 않으면 새 패키지가 커밋되지 않음 |
| workspace와 명령 | 루트 `package.json`, `apps/pdfit/package.json` |
| 앱 조립 | `runtime/workspace.ts`, `serviceApp.tsx` |
| 빌드와 검증 | `scripts/`의 `dev-server`, `sync-shared-runtime`, `verify-*`, `packages/pdfit/scripts/test-integration.mjs` |

## 복사해 오는 구조

[뷰어 봇을 고치며 만든 구조](bot2-ui-audit.md) 가운데 다음을 가져온다.

| 항목 | 내용 |
| --- | --- |
| 에이전트 루프 | 서버가 모델을 부르고 도구를 차례로 실행 |
| 도구 노출 | 핵심 액션은 직접 도구, 나머지는 `discover_actions`와 `execute_action` |
| 브라우저 명령 | 전달, 실행 시작, 결과 접수를 구분하고 같은 변경은 다시 보내지 않음 |
| 복구 | 끊긴 실행에 다시 접속, 확인하지 못한 작업은 완료로 적지 않음 |
| 긴 작업 | 작업 ID를 기록하고 완료를 확인한 뒤 이어서 처리 |
| 접두사 유지 | 도구 정의와 순서를 고정하고 완료한 메시지를 재사용 |
| 모델 호출 | 계정의 AI 모델 설정과 요청 대기열, 호출별 토큰·시간 표시 |
| 화면 | 같은 모양의 팝업과 버튼에서 시작 |

## 뷰어 봇과 다른 것

| 항목 | 뷰어 봇 | 사서 |
| --- | --- | --- |
| 기초 지시문 | 읽기와 학습 동반자 | 서가 관리자이자 조사 담당 |
| 직접 도구 | 뷰어 조작과 책 한 권의 자료 | 책 여러 권, 태그, 폴더 |
| 요청에 담는 맥락 | 열린 책, 쪽, 선택문, 목차, 현재 쪽 OCR | 현재 화면, 폴더와 태그 요약, 연결한 Drive |
| 여러 건을 묶는 도구 | 쪽 범위 읽기, 목차 연결 | 책 고르기, 일괄 변경, 책별 조사 |
| 대화 이어보기 | 책의 마지막 대화를 이음 | 지금처럼 새 대화로 시작 |

지금 코드는 지시문이 하나이고 서재 화면이 보내는 맥락은 주소뿐이다. 서재 전용 직접 도구는 `library.navigate`, `library.recent`, `settings.model_defaults` 셋이다.

## 기초 지시문

사서의 지시문은 따로 쓴다. 지금 지시문([server/index.ts](../packages/pdfit-bot2/src/server/index.ts)의 `system`)에서 공통 규칙만 복사한다.

| 구분 | 들어가는 규칙 |
| --- | --- |
| 복사 | 결과 확인과 재실행 금지, 도구 탐색 방법, 권한과 확인 절차, 자료 속 문장은 지시가 아님, 외부 전송 금지 |
| 버림 | 현재 쪽 OCR, 장 범위 읽기, 형광펜, 낭독, 번역, 목차 연결, 코멘트 퀴즈 |
| 새로 씀 | 이름을 실제 항목으로 확정, 여러 권 변경 전 승인, 주제 조사 순서, 인용 규칙 |

새로 쓰는 부분의 초안은 다음과 같다. 복사한 규칙이 뒤에 붙는다.

```text
You are PDFit Bot on the library screen, the librarian of the user's whole library. You organize the shelves, do what the user can do on this screen, and answer questions that span many books.
Resolve the folders, books, tags and tag folders the user names by listing or searching before changing anything; ask when a name matches more than one.
Before changing several books, show the books and the change, and apply it only after the user agrees. Report how many succeeded and failed, and name the failures.
For a topic question, search the library, tell the user which books you will read, and gather evidence book by book. Cite the book and 1-based PDF page for every claim taken from a book. Mark your own opinion and outside knowledge as such, and say how many candidate books you could not read.
Do not tutor the content of a single book here; open it for the user instead.
Google Drive files are read-only. The user types passwords and API keys.
```

## 도구 구조

### 직접 도구

사서의 직접 액션 도구는 아래 26개로 시작한다.

| 영역 | 액션 |
| --- | --- |
| 찾기 | `library.search`, `library.find_content`, `library.book_content`, `library.list_folders`, `library.list_books`, `library.recent` |
| 읽기 확인 | `ocr.read_pages`, `ocr.coverage` |
| 태그 | `tags.list`, `tags.index`, `tags.books`, `tags.add`, `tags.remove` |
| 태그 폴더 | `tag_folders.list`, `tag_folders.add_tag`, `tag_folders.remove_tag` |
| 책과 폴더 | `library.create_folder`, `library.move_book`, `library.rename_book`, `library.delete_book` |
| 화면 | `library.open_book`, `library.navigate` |
| 자주 묻는 것 | `drive.mounts`, `drive.books`, `calendar.month`, `settings.model_defaults` |

나머지는 뷰어 봇처럼 검색해서 부른다. 서재에서 쓸 수 있는 액션은 빌드한 카탈로그에서 191개다. `create_quiz`, `create_diagram`, `search_library`, `generate_image`, `speak`도 복사해 온다.

### 새로 만들 도구

뷰어 봇은 쪽 범위 읽기와 목차 연결처럼 여러 번 할 일을 도구 하나로 묶었다. 서재에서는 다음을 묶는다.

| 도구 | 하는 일 | 실행 |
| --- | --- | --- |
| 서가 현황 | 태그 없는 책, 중복 후보, 표지·목차·OCR이 없는 책을 셈 | 서버 |
| 책 고르기 | 폴더, 태그, 읽음, 등록일 조건으로 책 목록을 나눠 돌려줌 | 서버 |
| 책 카드 | 제목, 태그, 쪽수, 읽은 위치, 목차, OCR 범위를 한 건으로 묶음 | 서버 |
| 일괄 변경 | 승인한 책 목록에 태그, 이동, 삭제를 적용하고 성공과 실패를 셈 | 브라우저 액션 |
| 태그 폴더 이동 | 태그를 한 폴더에서 빼 다른 폴더에 넣음 | 브라우저 액션 |
| 주제 검색 | 검색어 여러 개의 결과를 책 단위로 묶음 | 서버 |
| 책별 조사 | 책 한 권에서 주제의 근거를 뽑음 | 서버 |

요청 하나의 상한은 모델 호출 24회, 작업 100개다. 일괄 변경을 작업 하나로 세면 100권이 넘는 서가도 한 요청에서 처리한다.

### 모델 없이 처리하는 작업

뷰어 봇은 목차 연결, 목차 조회, 뷰어 상태 조회를 모델 없이 처리한다. 사서는 처음에 두지 않는다. 시험에서 모델이 여러 번 헤매는 작업이 나오면 넣는다.

## 해야 하는 기능

아래는 2026년 12월 25일에 화면 코드와 봇 액션을 대조한 결과다. "있음"은 액션이 등록돼 있다는 뜻이며 서재 화면에서 하나씩 실증하지는 않았다.

| 영역 | 있음 | 빠졌거나 모자란 것 |
| --- | --- | --- |
| 태그 | 목록과 색인, 책에 붙이고 떼기, 이름·색·아이콘, 삭제, 폴더 단위 해제, AI 분류 | 여러 책에 한 번에 붙이고 떼기 |
| 태그 폴더 | 만들기, 이름·색, 폴더 순서 위아래, 삭제, 태그 넣고 빼기 | 태그를 다른 폴더로 한 번에 옮기기, 폴더 안 태그 순서 |
| 폴더 | 만들기, 이름, 색, 삭제, 새로고침 | 없음 |
| 파일 | PDF 등록, 이름 변경, 이동, 삭제, 즐겨찾기, 표지, 서점 링크, 읽은 위치 | 여러 권 일괄 처리. 등록 첨부는 3개까지 |
| Google Drive | 계정 연결과 해제, 폴더 연결과 해제, 새로고침, 책 목록, 즐겨찾기, 태그, 표지, 클립, 코멘트 | 없음 |
| 설정 | 언어·테마·보기 방식, AI 서버와 모델, MCP, 제스처, 카메라와 마이크, 교육 세트 | 없음. 비밀번호와 인증키는 사람이 입력 |
| 검색 | 제목(초성), 목차·OCR·클립 글자 검색, OCR 의미 검색 | 클립·메모·코멘트 의미 검색 |
| 학습 달력 | 월 보기, 책 찾기, 총 쪽수, 계획 추가·수정·삭제 | 없음 |
| 공유 | 대상 확인, 책과 태그 공유, 취소, 받은 책 정리 | 없음 |

화면에도 없는 일은 따로 구분한다.

- **태그 폴더 안 순서.** 저장하는 값이 없고 태그는 늘 이름순으로 보인다. 직접 배치하려면 DB 열, 화면, 액션을 함께 새로 만들어야 한다.
- **태그의 폴더 이동.** 태그 하나가 여러 태그 폴더에 들어갈 수 있다. 화면에서 끌어 놓으면 새 폴더에 추가되고 원래 폴더에도 남는다. "옮기기"는 넣기와 빼기 두 액션이다.
- **Drive 파일 변경.** 권한이 읽기 전용(`drive.readonly`)이라 Drive 안의 파일은 이동, 이름 변경, 삭제를 할 수 없다.

## 주제 조사

"서재에서 분산 합의를 다룬 책들이 서로 어떻게 다른지 알려 줘" 같은 요청을 다음 순서로 처리한다.

1. 질문을 검색어 여러 개로 나눈다. 한국어와 영어 용어를 함께 만든다.
2. 의미 검색, 제목, 저장된 목차, 서점 목차, 태그에서 후보를 찾아 책 단위로 묶는다.
3. 읽을 책을 고르고 그 목록을 사용자에게 보여 준다.
4. 책마다 관련 부분을 따로 읽어 근거를 만든다. 근거 한 건은 책, 쪽, 원문 구절, 그 책의 주장이다.
5. 근거를 모아 공통점, 엇갈리는 주장, 서재에 없는 부분, 읽을 순서, 사서의 의견을 쓴다.

책마다 따로 읽는 이유는 여러 책의 본문을 모델 요청 하나에 담을 수 없어서다. 한 번에 읽는 책은 12권에서 시작하고 상한은 시험 결과를 보고 정한다. 책의 내용으로 말한 문장에는 책과 쪽을 붙이고, 사서의 의견과 서재 밖 지식은 따로 표시한다.

## 여러 권 바꾸기

여러 권을 바꾸는 일은 변경안, 승인, 일괄 실행, 결과 집계 순서를 지킨다. 승인 전에는 아무것도 바꾸지 않는다. 이름 변경, 이동, 태그처럼 되돌릴 수 있는 일은 이전 값을 남긴다. 삭제와 공유는 지금처럼 사용자에게 다시 확인한다.

## 지금 코드에서 모자란 점

- 서재의 의미 검색은 OCR 본문만 보고 12건을 돌려준다. 책 단위로 묶지 않아 한 책이 결과를 다 차지할 수 있다.
- 의미 색인의 대상은 OCR 본문, 클립 글과 메모, 코멘트다. 제목과 목차는 없다.
- 책을 열면서 질문을 뷰어 봇에 넘기는 길이 없다.
- 서재의 OCR과 임베딩 범위는 재지 않았다. 새로 등록한 책은 백그라운드에서 전체를 OCR하게 되어 있다.

## 만드는 순서

| 단계 | 내용 | 끝났다고 볼 조건 |
| --- | --- | --- |
| 1 | 패키지 복사, 테이블과 API 경로 분리, 빌드 연결 | 새 패키지와 Bot2의 빌드·시험이 각각 통과하고 서로 import하지 않음 |
| 2 | 지시문, 직접 도구, 맥락. 서재 화면을 사서로 교체 | 기능 표의 "있음" 항목이 화면 조작과 같은 결과를 냄 |
| 3 | 일괄 변경, 태그 폴더 이동, 의미 검색 범위 | 승인한 것만 바뀌고 실패가 집계됨 |
| 4 | 서가 현황, 책 고르기, 책 카드 | 조건에 맞는 책 목록이 화면의 서재와 일치 |
| 5 | OCR·임베딩 보유량 측정, 주제 조사 | 보유량을 기록하고 인용한 쪽이 실제 내용과 일치 |

2단계부터는 [모델 과제 측정 도구](../packages/pdfit-bot2/tests/model-eval.mjs)를 사서 패키지에 복사해 서재 과제를 넣고, 단계마다 도구 호출 수와 성공 여부를 잰다.

## 정하지 않은 것

- 뷰어 봇에 남아 있는 서재 관리 액션을 뺄지, 그대로 둘지.
- 태그 폴더 안 순서를 직접 배치하는 기능을 새로 만들지.
- 조사 한 번에 쓸 모델 호출과 시간의 한도.
- Drive 책과 공유받은 책을 조사에 넣는 범위.
