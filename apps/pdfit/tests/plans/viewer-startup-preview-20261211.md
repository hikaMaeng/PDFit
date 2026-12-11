# 시작 페이지 미리보기

## 목표

오래 걸리는 Free PDF에서 지정한 페이지를 먼저 보여주고 같은 리비전의 WebGPU 화면으로 전환한다.

## 환경과 준비

- 공식 `npm run deploy:standalone`과 실제 Google Chrome 탭의 Browser Use를 사용한다.
- 32 MiB 이상이며 정상적으로 열리던 로컬 PDF를 고른다. 시험용 페이지 번호와 복구할 위치를 기록한다.
- 서버 워커 격리 검증은 공유 패키지 빌드 뒤 `node --test packages/pdfit/tests/pdf-preview.test.mjs`로 실행한다.

## 절차

1. 브라우저에서 문서를 1쪽이 아닌 위치로 연다.
2. 미리보기 이미지의 페이지와 문서 리비전을 확인한다. 이미지가 보이는 동안 전체 뷰어의 입력은 잠겨 있어야 한다.
3. 루트 상태가 `ready`로 바뀌고 같은 리비전이 유지되는지 확인한다. 뷰어 상태에 원한 페이지와 WebGPU가 표시돼야 한다.
4. 선읽기를 추가한 빌드에서는 미리보기 안에서 이전·다음 페이지와 범위 밖의 이동 대기를 확인한다. 원래 쪽으로 돌아와 전체 뷰어가 같은 쪽을 그리는지 살핀다.
5. 소형 PDF에서 기존 경로로 열리는지 확인한다.

## 수집할 결과와 요소

- `data-testid="pdf-startup-preview"`, `data-pdf-preview-state`, `data-pdf-preview-shown`, `data-pdf-preview-prefetched`, `data-pdf-preview-revision`
- 역할 `status`, 이름 `viewer status`의 실제 페이지·백엔드
- 커밋·배포 버전, Docker 상태, 브라우저에서 관찰한 오류와 결과
