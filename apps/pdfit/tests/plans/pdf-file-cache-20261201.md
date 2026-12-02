# 서재 PDF 캐시 검증 계획

## 환경

작성일은 2026-12-01이다. Free 컨테이너를 `npm run deploy:standalone`으로 배포한다. 대상으로 `http://127.0.0.1:15203`과 컨테이너에 마운트된 SMB 서재를 사용한다. Docker 검증 스크립트는 실행마다 고유한 폴더를 만들고 검증이 끝나면 삭제한다.

## 검증 항목

| 검증 | 합격 기준 |
| --- | --- |
| PDF 응답 | 세 경로에서 읽은 바이트와 `Content-Range`가 일치한다. `HEAD`, 다운로드, 조건부 요청, 편집 버전 검사가 동작한다. |
| 용량 | 제한에 맞는 PDF는 최근 두 권과 스무 권을 남긴다. 읽는 동안 퇴출되거나 복사가 취소되어도 잘못된 바이트를 반환하지 않는다. |
| 파일 변경 | 이름 변경과 이동 뒤 기존 바이트가 적중한다. 덮어쓰기와 페이지 편집 뒤 갱신된 PDF를 읽는다. |
| 파일 삭제 | 삭제 접수 뒤 워커가 실제 파일을 보유 중이어도 이전 URL은 `404`를 반환한다. 복사 중 삭제하면 임시 파일도 정리한다. |
| 동기화 | 스캔에서 확인한 변경·누락 원본은 양쪽에서 제거한다. |
| 재시작 | 컨테이너 ID가 그대로이고 서비스가 다시 `healthy`가 된다. 첫 요청 전 디스크 캐시가 비며 기존 PDF를 처음 열면 `miss`가 나온다. |

## 실행

```powershell
npm run build:server --workspace=@pdfit/pdfit
node --test packages/pdfit/tests/pdf-file-cache.test.mjs
$env:PDFIT_TEST_OUTPUT = 'test/20261201/pdf-file-cache'
node apps/pdfit/tests/pdf-file-cache-docker.mjs --restart
```

Docker 스크립트는 SMB에 올린 약 2 MiB PDF에서 256 KiB 범위 요청을 반복한다. 응답 헤더와 본문 완료 시간을 계층별 p50·p95로 남긴다. Chromium에서는 `viewer status` 상태 영역의 페이지 수와 보이는 캔버스를 확인한다. `X-Pdfit-Cache`, Docker 상태, 측정값과 뷰어 캡처를 증거로 남긴다. 같은 환경의 페이지 편집 회귀 검증에는 `apps/pdfit/tests/viewer-page-edit-browser.mjs`를 사용한다.

Chromium에서 메모리에 있는 책, 아직 열지 않은 책, 디스크에만 남은 책을 차례대로 연다. PDF 전체 응답의 `X-Pdfit-Cache`와 타이틀바 오른쪽 끝 `img`의 접근성 이름이 일치해야 한다. 이름은 `인메모리 캐시에서 PDF를 읽음`, `원본 파일에서 PDF를 읽음`, `Docker 디스크 캐시에서 PDF를 읽음`이다. 아이콘에 포커스를 주면 같은 이름의 툴팁이 표시된다. 각 화면을 캡처한다. 타이틀바를 확인할 때는 `--restart` 없이 실행해도 된다.
