# OCR 팝업과 줄별 음성 캐시 시험

2026-12-04 작성. Google Chrome의 Browser Use로 격리 Free 서재를 연다. [PDF 생성기](../../../../packages/pdfit/tests/fixtures/pdfFixture.mjs)로 두 쪽짜리 시험 PDF를 만든다. 첫 쪽에는 `First line. Second line. Third line.`을 넣고 둘째 쪽에도 텍스트를 넣는다. 시험 LLM은 모든 문장을 선택하고, 시험 TTS는 유효한 MP3를 반환한다. 둘째 문장 응답을 늦춰 색 전환을 관찰한다.

1. **페이지 텍스트 읽기**로 **OCR** 대화상자를 연다. 제목 끝에 파일명이 없는지, 복사·수정·삭제·자동이동·페이지 이동·새로고침·닫기 순서와 왼쪽 아래 재생 버튼을 확인한다. 시험 OCR을 스캔한 뒤 Markdown 편집·저장·복사를 확인한다.
2. **낭독 대본 만들기**를 눌러 본문 아래 줄별 대본이 나오는지 확인한다. `page-ocr-scroll`을 움직여 두 영역이 함께 움직이는지 확인한다. 팝업을 좁혀 가로 넘침이 생기는지 본다.
3. **소리 내어 읽기**를 누르고 `page-speech-progress-box`와 `page-speech-line`의 회색, 노란색, 초록색을 확인한다. 음성이 없는 줄에서는 **이 줄의 음성 캐시 삭제** 버튼이 비활성 상태여야 한다.
4. **낭독 대본 수정**을 열어 기존 줄 사이에 문장을 삽입하고, 다른 줄을 수정하거나 삭제하며, 끝에 한 줄을 추가한다. 저장 후 그대로인 줄만 초록색이어야 한다. 서버를 재시작하고 같은 쪽에서 캐시 상태를 다시 확인한다.
5. 캐시가 있는 줄의 **이 줄의 음성 캐시 삭제**를 누른다. 대본 문장은 그대로 남고 이 줄만 회색이어야 한다. 다시 읽을 때 캐시 없는 줄만 TTS에 요청하는지 시험 서버 로그를 확인한다.
6. 시험 쪽에서 **낭독 대본 삭제**와 **OCR 본문 삭제**를 차례로 확인한다. 대본 삭제 뒤 OCR 본문이 남아야 한다. OCR 삭제 뒤 새로고침하면 **스캔하기**가 나타나야 한다.

Docker 상태와 마운트, 시험 TTS가 받은 문장, Chrome 동작 결과를 기록한다. `node --test packages/pdfit/tests/page-speech.test.mjs packages/pdfit/tests/ocr.test.mjs packages/pdfit/tests/viewer-ocr-layout.test.mjs`는 중복 문장, 합성과 편집이 겹치는 경우, OCR 삭제에 따른 캐시 정리를 검사한다.
