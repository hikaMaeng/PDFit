# PDFGPU detail DPI 연동 시험 보고 (2026-12-26)

[시험 계획](../plans/pdfgpu-detail-dpi-20261226.md)

## 반영

- 기능 리비전 `d6ae42cb`(작업 브랜치 `main`)에 [detailResolution.ts](../../../../packages/pdfit/src/front/components/PdfGpuViewer/detailResolution.ts)와 뷰어 연동을 넣었다.
- `detailDpiForView`는 `normalizeDetailDpi(max(192, 96 × zoom × devicePixelRatio))`로 48 DPI 단위의 192~384 DPI를 고른다. 뷰어는 컨트롤러 상태, 창 크기, `matchMedia` 해상도 질의가 바뀔 때 `setDetailDpi`로 반영하고 값이 같으면 호출하지 않는다.
- `@pdfgpu/core`는 PDFGPU 0.1.19(`bf85ef49`) 그대로다.
- 로컬 패치를 제거했다. `.local/patches/apply-pdfgpu-dpr.mjs`를 `.local/backups/patches/apply-pdfgpu-dpr.mjs.20261226`으로 옮기고 `update-local.sh`에서 적용 단계를 지웠다. 의존성은 `npm ci`로 0.1.19를 새로 설치했다.

## 자동 시험

| 명령 | 결과 |
| --- | --- |
| `npm run build:pdfit` | 성공 |
| `node --test packages/pdfit/tests/detail-resolution.test.mjs packages/pdfit/tests/pdfgpu-integration.test.mjs` | 12건 통과 |
| `npm run test:release` | 통합 시험 131건 통과. 단위 시험 753건 중 693건 통과, 60건 건너뜀, 실패 0 |
| `npm run verify:repo`, `verify:import-boundaries`, `verify:pdfit` | 통과 |

`test:release`는 macOS 기본 `TMPDIR`(`/var/folders/...`, `/var` 심볼릭 링크)에서 `library-file-operations.test.mjs`의 경로 검사가 `ELOOP`로 실패했다. 이번 변경과 무관한 시험 환경 경로 문제라 `TMPDIR=/private/tmp/pdfit-release-tmp`로 다시 실행해 위 결과를 얻었다.

## 로컬 컨테이너

- 업데이트 전 PostgreSQL 백업: `.local/backups/postgres-0.6.0-20261226-093129.sql` (609K)
- 이전 이미지 태그: `pdfit-local-pdfit:pre-update-0.6.0-20261226-093129`
- `compose.local.yml`로 `pdfit` 서비스를 빌드·재생성했다. 컨테이너 상태는 healthy, `/health` 응답은 `{"ok":true,"service":"pdfit"}`, 이미지 ID는 `sha256:b63050ec2c8c4f30814fe850761c9065c87afe0e9d29d6bb195591ea137bb13b`다.
- 컨테이너 안의 패키지 버전은 `0.7.1`이고 빌드 산출물에 `detailResolution.js`가 포함된 것을 확인했다.

## Chrome 인수

실행하지 못했다. 이 세션에서는 Google Chrome용 Browser Use 도구에 연결할 수 없었다. 계획의 1~5번 항목을 실제 Google Chrome 탭에서 수행하지 못했으며, Playwright나 다른 브라우저 도구로 대체하지 않았다. 배율·확대에 따른 화면 선명도는 아직 실증 확인 전이다.
