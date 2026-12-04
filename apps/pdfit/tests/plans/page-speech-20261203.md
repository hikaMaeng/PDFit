# OCR 팝업 읽기 테스트

2026-12-03 작성.

운영 서재와 데이터 경로를 분리한 Free Docker에서 실행한다. `Fixtures/Speech fixture.pdf`는
텍스트 레이어가 있는 두 쪽짜리 PDF다. [테스트 PDF 생성기](../../../../packages/pdfit/tests/fixtures/pdfFixture.mjs)로
만들고 AI 서버가 등록되지 않은 상태에서 시작한다. 첫 페이지 OCR에 한국어 본문, 표, 그림 캡션을 시험 데이터로 저장한다.

1. `npm run build:pdfit` 뒤
   `node --test packages/pdfit/tests/page-speech.test.mjs packages/pdfit/tests/ocr.test.mjs`를 실행한다.
   정상 요청, 빈 선택, 원문에 없는 문구, OCR 버전 변경 시 합성 호출 여부를 확인한다.
2. Chrome의 Browser Use에서 격리 인스턴스를 열고, Docker에서 접근 가능한 APIbond와 시험용 본문 추출 모델 및 등록한 목소리를 준비한다. 합성 문장을 확인해야 하는 항목은 시험 모델의 요청 기록과 대조한다.
3. **AI 서버 추가** 대화상자에서 **음성 합성 사용**을 켜고 모델 입력을 비운 채 저장한다.
   목록에 Qwen3-TTS 1.7B와 입력한 목소리가 저장됐는지 확인한다.
4. 대화상자의 페이지 이름과 **소리 내어 읽기**, **일시정지**, **이어 듣기**, **정지**,
   **재생** 버튼을 이름으로 찾는다. 이어 듣기 시작 시간을 일시정지 시각과 비교한다.
   정지 후에는 0초에서 시작하고, 페이지 이동 시 음성이 해제돼야 한다.
5. 합성 요청에서 표 값과 그림 캡션이 빠졌는지, MP3가 재생되는지 확인한다.
   `result.json`, 설정 화면, 일시정지 화면과 MP3를 결과 폴더에 남긴다.
   [페이지 OCR 회귀 계획](page-ocr-popup-20261127.md)를 기본 WebGPU 뷰어에서 실행한다.
