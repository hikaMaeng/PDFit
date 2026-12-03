# OCR 팝업 읽기 테스트

2026-12-03 작성.

운영 서재와 데이터 경로를 분리한 Free Docker에서 실행한다. `Fixtures/Speech fixture.pdf`는
텍스트 레이어가 있는 두 쪽짜리 PDF다. [테스트 PDF 생성기](../../../../packages/pdfit/tests/fixtures/pdfFixture.mjs)로
만들고 AI 서버가 등록되지 않은 상태에서 시작한다. 브라우저 시나리오가 첫 페이지
OCR에 한국어 본문, 표, 그림 캡션을 저장한다.

1. `npm run build:pdfit` 뒤
   `node --test packages/pdfit/tests/page-speech.test.mjs packages/pdfit/tests/ocr.test.mjs`를 실행한다.
   정상 요청, 빈 선택, 원문에 없는 문구, OCR 버전 변경 시 합성 호출 여부를 확인한다.
2. `PDFIT_SPEECH_TEST_ORIGIN`에 격리 인스턴스 주소,
   `PDFIT_SPEECH_TEST_APIBOND`에 호스트에서 접근하는 APIbond 주소(`/v1` 직전까지),
   `PDFIT_SPEECH_TEST_LLM`에 본문 추출 모델, `PDFIT_SPEECH_TEST_VOICE`에 등록된 목소리 ID,
   `PDFIT_SPEECH_TEST_OUTPUT`에 결과 폴더를 지정한다.
   `node apps/pdfit/tests/page-speech-browser.mjs`로 실행한다. 테스트 프록시가 Docker
   요청을 APIbond로 전달하며 합성에 보낸 문장을 기록한다.
3. **AI 서버 추가** 대화상자에서 **음성 합성 사용**을 켜고 모델 입력을 비운 채 저장한다.
   목록에 Qwen3-TTS 1.7B와 입력한 목소리가 저장됐는지 확인한다.
4. 대화상자의 페이지 이름과 **소리 내어 읽기**, **일시정지**, **이어 듣기**, **정지**,
   **재생** 버튼을 이름으로 찾는다. 이어 듣기 시작 시간을 일시정지 시각과 비교한다.
   정지 후에는 0초에서 시작하고, 페이지 이동 시 음성이 해제돼야 한다.
5. 합성 요청에서 표 값과 그림 캡션이 빠졌는지, MP3가 재생되는지 확인한다.
   `result.json`, 설정 화면, 일시정지 화면과 MP3를 결과 폴더에 남긴다.
   [페이지 OCR 회귀 시나리오](../page-ocr-popup-browser.mjs)를 기본 WebGPU 뷰어에서 실행한다.
