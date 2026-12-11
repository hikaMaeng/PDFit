# 시작 페이지 미리보기

## 목표

오래 걸리는 Free PDF에서 지정한 페이지를 먼저 보여주고 같은 리비전의 WebGPU 화면으로 전환한다.

## 환경과 준비

- 공식 `npm run deploy:standalone`과 실제 Google Chrome 탭의 Browser Use를 사용한다.
- 32 MiB 이상이며 정상적으로 열리던 로컬 PDF를 고른다. 시험용 페이지 번호와 복구할 위치를 기록한다.
- 서버 워커 격리 검증은 공유 패키지 빌드 뒤 `node --test packages/pdfit/tests/pdf-preview.test.mjs`로 실행한다.

## 절차

1. 브라우저에서 문서를 1쪽이 아닌 위치로 연다.
2. 미리보기 이미지의 페이지와 리비전을 기록한다. 툴바 아래에서 진행 막대와 숫자가 모두 보이는지 확인한다.
3. WebGPU 전환 전에 기존 툴바의 앞뒤 이동과 번호 입력을 쓴다. 선읽기 범위 밖 번호는 대기 안내가 나오고 화면의 쪽 번호는 그대로여야 한다.
4. 한 쪽·두 쪽·연속 스크롤, 너비·높이 맞춤, 확대·축소, 이미지 반전, 배경색을 각각 바꿔 본다. 이미지의 크기나 배치와 색이 바로 바뀌는지 살핀다. 원본 다운로드, 댓글, Bot, 클립 목록은 열리고 OCR·번역·기울기 보정·페이지 위 그리기는 잠겨 있어야 한다.
5. 전환 전에 쪽과 보기 설정을 지정한다. 같은 리비전의 WebGPU 화면에 최종 쪽과 설정이 적용되고 잠겼던 도구가 풀리는지 확인한다.
6. 소형 PDF를 기존 경로로 열어 진행률과 툴바를 확인한다.

## 수집할 결과와 요소

- `data-testid="pdf-startup-preview"`, `data-pdf-preview-state`, `data-pdf-preview-shown`, `data-pdf-preview-prefetched`, `data-pdf-preview-revision`
- 역할 `status`, 이름 `viewer status`의 실제 페이지·백엔드
- 커밋·배포 버전, Docker 상태, 브라우저에서 관찰한 오류와 결과
