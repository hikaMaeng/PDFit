# PDF 내장 텍스트 자동 표시 검증

2026-12-13에 `origin/main`의 `05172c70`을 PDFit Free에 배포했다. `npm run deploy:standalone`이 끝났고 `pdfit-pdfit-1`은 `healthy`였다. 같은 데이터, 북마크, SMB 서재 볼륨을 사용했다.

## Chrome 실증

[운영 PDFit](https://pdfit.neurondev.net)에서 실제 Chrome 탭을 Browser Use로 조작했다.

| 확인한 동작 | 관찰 결과 |
| --- | --- |
| `AI_측정_과학_한국어판.pdf` 3쪽에서 OCR 열기 | 배포 전에는 미스캔 안내가 떴다. 배포 뒤에는 스캔하기를 누르지 않아도 ‘머리말’을 포함한 2,077자가 표시됐다. 본문의 출처는 `text-layer`였다. |
| OCR 팝업의 다음 페이지 누르기 | 4쪽의 다른 본문이 `text-layer`로 표시됐다. |
| OCR 팝업을 닫고 다시 열기 | 뷰어의 3쪽에 해당하는 본문이 처음 표시한 내용과 같았다. |
| `Three.js로 3D 그래픽만들기.pdf` 1쪽에서 OCR 열기 | 미스캔 안내와 스캔하기 버튼이 표시됐다. 실증 중에는 스캔하기를 누르지 않았다. |

화면 캡처는 로컬 `test/20261213/page-ocr-text-layer/`의 `page-3.png`와 `image-only.png`에 있다. 사용자가 브라우저 조작을 중단해 Chrome 네트워크 기록은 확보하지 못했다.

## 격리 시험

- `npm run test:ocr` 23개 통과. 내장 텍스트 저장, 동시 요청, 기존 수정과 결과 없음 보존을 확인했다. 내장 텍스트가 없거나 손상된 숨은 텍스트만 있으면 자동 조회가 렌더링이나 모델 요청 없이 끝났다. 수동 스캔에서는 모델 요청이 실행됐다.
- `viewer-ocr-layout.test.mjs` 3개 통과. 공식 빌드에서 LLM 요청 정책 시험 4개도 통과했다.
- 별도로 실행한 `page-translation-freshness.test.mjs`는 4개 중 1개 실패했다. OCR 변경 파일을 배포 전 `e8cf9548` 버전으로 로드했을 때도 같은 단언이 실패했다. 이 시험의 OCR 응답 모의 데이터에는 필수 필드인 `cached`, `pageIndex`, `pageCount`, `durationMs`가 빠져 있다.
