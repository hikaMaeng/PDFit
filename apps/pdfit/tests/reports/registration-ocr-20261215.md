# 새 책 자동 OCR 시험 결과

2026년 12월 15일, Free 격리 서재에서 두 권을 등록했다. 두 책의 다섯 페이지를 각각 한 번씩 처리했다. 모델을 설정하지 않아 그림 한 쪽은 미스캔으로 남았다.

## Chrome에서 확인한 결과

`npm run deploy:standalone`으로 Compose 프로젝트 `pdfit-autoocr-1215`를 배포했다. Docker가 네트워크 주소를 자동으로 할당하지 못해 시험용 서브넷 두 개를 지정했다. 컨테이너 상태는 `healthy`였다.

Google Chrome의 Browser Use로 `http://127.0.0.1:15297`에 접속했다. 시험 계정의 서재에 두 파일을 넣고 **폴더 새로고침**을 눌렀다. 뷰어를 열기 전에 **페이지 OCR**에서 `Zirconium`을 검색했다. 폴더를 다시 갱신하고 Chrome 탭을 새로고침한 뒤에도 두 결과가 그대로 나왔다.

| 파일 | 검색 결과 | 스캔 기록 |
| --- | --- | --- |
| AutoOCR-Mixed.pdf | 3쪽, Zirconium after image | 1·3쪽 텍스트 저장, 2쪽 미스캔, 4쪽 결과 없음 |
| AutoOCR-Digital.pdf | 1쪽, Zirconium second book | 1쪽 텍스트 저장 |

혼합 PDF의 검색 결과를 열자 뷰어가 3쪽을 표시했다. **스캔 상태**에 위 표와 같은 결과가 나왔다. 서버 로그에 각 책의 `automatic: true` 시작 기록이 한 건씩 있었다. 그림만 있는 2쪽은 `unavailable`, `retryScheduled: false`였다. 모든 페이지의 `attempt` 값은 1이었다.

시험 PDF와 화면 기록 `search.jpg`, `page-status.jpg`, 서버 기록 `scan.log`는 `test/20261215/autoocr/`에 보관했다.

## 자동 시험과 빌드

- OCR, 백그라운드 작업, 업로드 순서 시험 57건 통과. 모델의 정상 응답과 HTTP 503은 모의 응답으로 시험했다. 실제 모델 추론과 Chrome 파일 업로드는 이번 시험에서 제외했다.
- PostgreSQL 17 격리 시험 97건 통과. 동시 등록, 같은 페이지의 중복 시도 차단, 저장소 재생성과 이동 후 이어 읽기, 삭제를 확인했다.
- Free 빌드, 모델 요청 정책 시험 7건, `npm run verify:pdfit` 통과.
- `npm run verify:repo`는 `packages/pdfit/src/common/protocol/study-comic/batch.ts` 3행의 `../../outlines/preface.js` 참조에서 중단됐다. 변경 전 커밋 `64500322`에도 같은 참조가 있다.
