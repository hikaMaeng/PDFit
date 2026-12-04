# Bot 도구 설명과 입력 검증

2026-12-04 등록.

## 격리 환경

`node apps/pdfit/tests/fixtures/scan-library.mjs <books-directory>`로 합성 PDF 다섯 권을 만든다. 별도 Compose 프로젝트와 PostgreSQL 데이터 폴더에서 `npm run deploy:standalone`을 실행한다. 루프백 주소에서 서비스 응답과 Docker 상태를 확인한다. 채팅 모델은 APIbond의 `qwen36-35b`를 쓴다.

## 확인 항목

| Chrome에서 보내는 요청 | 첫 호출과 확인할 결과 |
| --- | --- |
| 찾아보기 원문 두 줄이 있는 합성 PNG를 첨부하고 등록 요청 | `book_index.import_ocr`가 이미지에서 읽은 `text`를 받고 두 색인어와 인쇄 쪽수를 저장 |
| 내장 목차 제목 하나 변경 | `edit_book_outline`의 `updates`에 기존 키와 새 제목이 들어가며 PDF 링크 유지 |
| 2쪽에 이미지와 코멘트 저장 | `book_comment.create`가 PDF 2쪽 이미지와 코멘트를 저장 |
| 좌표, 메모, 테두리 색을 지정해 클립 생성 | `book_clip.create`가 페이지와 좌표를 받고 메모와 색을 한 클립에 저장 |
| 제공한 원문을 번역해서 저장 | `page_translation.save_new`가 원문을 받고 해당 쪽 번역을 저장 |
| 현재 탭에서 7쪽으로 이동 | `viewer.navigate`가 7쪽을 열며 문서가 바뀌지 않음 |

실제 Chrome의 Browser Use로 /viewer에서 **Bot**을 열고 **질문**과 **질문 보내기**를 사용한다. 호출이 끝나면 도구 이름을 눌러 **인자**와 **응답**을 펼친다. **적용됨**만 확인하지 말고 **찾아보기**, **목차**, **코멘트**, **번역**, 페이지 번호와 저장값을 대조한다. 실행 로그와 화면 증거는 `test/20261204/bot-tool-contract/`에 둔다.

## 자동 시험

`node --test packages/pdfit/tests/book-bot-tool-schema.test.mjs apps/pdfit/tests/ai-model-timeout.test.mjs packages/pdfit/tests/book-index.test.mjs`로 도구 카탈로그, 권한에 따른 액션 노출, 서로 다른 액션의 인자를 섞었을 때의 거절을 확인한다.
