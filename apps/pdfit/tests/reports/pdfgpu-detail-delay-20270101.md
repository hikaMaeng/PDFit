# 첫 화면과 이동 후 고해상도 요청까지 100ms 대기

PDFit 0.7.14에 PDFGPU 0.1.20의 커밋 `9c14aff`를 반영했다. 고해상도 타일을 요청하기 전 대기 시간은 첫 화면에서 200ms, 이동 후 400ms였고 이번에 둘 다 100ms로 줄였다. 주변 페이지 미리 읽기는 마지막 페이지 변경 후 400ms가 지나면 양방향으로 돌아간다.

## 가상 시계 시험

PDFGPU 단위 시험 102개와 PDFit의 `pdfgpu-integration.test.mjs` 8개가 통과했다. 미리보기가 준비되고 워커가 비어 있을 때 첫 화면에서 99ms까지 요청이 없었고 100ms에 첫 타일을 요청했다. 80ms에 페이지를 바꾸면 179ms까지 기다린 뒤 180ms에 새 페이지의 타일을 요청했다. PDFGPU에서 80ms 간격으로 여섯 번 이동했을 때도 마지막 화면에서만 요청이 나갔다.

## Google Chrome

[개발 서버](http://127.0.0.1:15293)에서 `npm run test:release`로 빌드한 뷰어를 `npm run dev -- --no-build`로 실행했다. Chrome 확장 Browser Use로 《DIFFUSION MODEL - 생성형 AI 모델의 이론과 응용》을 열고 WebGPU의 페이지별 표시 상태를 확인했다.

| 조작 | 표시 결과 |
| --- | --- |
| 처음 열기 | 223쪽에서 `detail` |
| 다음 페이지 버튼 | 224쪽에서 `detail`. 이때 226쪽은 `preview` |
| Page Down 두 번 | 226쪽이 `detail`로 바뀜 |
| Page Up 세 번 후 새로고침 | 223쪽 복원, `detail`과 본문 표시 확인 |

Chrome 콘솔 오류는 0건이었다. 100ms는 가상 시계로 확인한 요청 대기 시간이다. Chrome에서 화면을 다 그리기까지 걸린 시간은 측정하지 않았다.

`npm run test:release`에서 단위 시험 699개가 통과했고 77개는 건너뛰었다. 별도 PostgreSQL 통합 시험은 149개 모두 통과했다. 시험이 끝난 뒤 임시 Docker 컨테이너 `pdfit-integration-64dcd380-f051-4a6a-a5eb-20ec015dc5dd`가 사라진 것을 확인하고 개발 서버를 종료했다.
