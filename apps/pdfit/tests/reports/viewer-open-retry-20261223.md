# PDF 원본 연결 재시도 (2026-12-23)

## 장애 확인

운영 환경 `https://pdfit.neurondev.net`에서 `AI 에이전트 인 액션.pdf`를 열면 연결 오류가 표시됐다. Nginx의 `proxy-host-9_access.log`에 21:42:48부터 21:42:54까지 미리보기와 원본 요청의 HTTP 503 응답이 각각 세 건 남아 있었다. 최초 응답 크기 100바이트와 이어진 94바이트는 각각 `LibraryOfflineError`의 시간 초과와 NAS 접근 대기 응답 크기에 일치한다. 로그에서 응답 본문은 확인할 수 없었다.

21:43:37 새 Chrome 탭에서 같은 리비전의 파일을 다시 열었다. 21:43:52 원본 245,551,704바이트를 받았고 WebGPU 상태는 `detail`, 21/380쪽, 100%로 확인됐다. Chrome 콘솔에는 오류나 경고가 없었다.

## 수정 및 시험

WebGPU 원본 요청에 기존 `openPdfWithRetry`를 적용했다. 서버의 `Retry-After`를 고려해 최대 다섯 번 재시도하고 뷰어를 닫으면 대기를 취소한다. 파일이 없거나 리비전이 바뀐 응답은 바로 처리한다.

격리 worktree에서 `npm run build:front --workspace=@pdfit/pdfit`와 `npm run verify:repo`가 통과했다. `open-pdf-reader.test.mjs`와 `viewer-opening.test.mjs`는 10건 모두 통과했다. 타이머를 모의해 15초 대기가 두 차례 이어지는 경우, 계속 실패하는 경우, 탭을 닫는 경우와 404·409 응답을 확인했다. 기존 단일 다운로드와 미리보기 시험도 통과했다.

`npm run test:pdfgpu` 14건과 `library-volume-guard.test.mjs` 5건도 통과했다.

## 배포 방법

사용자 요청에 따라 이번 배포에서 운영 DB와 계정·생성 데이터의 복사를 생략한다. 앞선 운영 리비전과 비교해 같은 버전의 프런트엔드 수정인지 확인한 뒤 앱을 교체한다. 변경 전 앱은 배포 디렉터리에 보관한다.

배포 후 Chrome 확인 결과는 실행 뒤 기록한다.
