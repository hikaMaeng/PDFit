# PDFGPU detail DPI 연동 계획 (2026-12-26)

## 요구

업스트림 PDFGPU HiDPI 수정이 머지된 뒤, 로컬 패치에만 있던 `detailDpi` 자동 상향을 PDFit 소비자 코드로 옮긴다. 로컬 `node_modules` 패치와 그 실행 단계를 없앤다.

## 배경

- `@pdfgpu/core@0.1.19`는 합성 캔버스 backing store를 `devicePixelRatio`에 맞추지만 `detailDpi`는 기본 192를 유지한다.
- 확대하거나 고배율 화면을 쓰면 detail 타일이 화면 기기 픽셀보다 낮은 해상도로 그려져 흐려진다.
- PDFit은 detail 품질 UI가 없고 항상 192 DPI에서 출발한다. 소비자 코드가 zoom과 화면 배율에 맞춰 기존 `setDetailDpi` API를 호출한다.

## 변경

1. `PdfGpuViewer/detailResolution.ts`에 순수 함수를 둔다.
   - 목표 DPI: `normalizeDetailDpi(max(192, 96 × zoom × devicePixelRatio))`
   - 48 DPI 단위로 반올림되고 192~384 범위다.
   - 잘못된 zoom·pixel ratio는 1로 본다.
2. 컨트롤러 생성 시 초기 zoom과 현재 배율로 초기 `detailDpi`를 정한다.
3. 뷰어는 컨트롤러 상태, 창 크기, `matchMedia` 해상도 질의 변화 때 다시 맞춘다. 값이 같으면 `setDetailDpi`를 부르지 않는다.
4. 단위 시험, 문서, 로컬 업데이트 스크립트를 정리한다.

## 자동 시험

- `npm run build:pdfit`
- `node --test packages/pdfit/tests/detail-resolution.test.mjs packages/pdfit/tests/pdfgpu-integration.test.mjs`
- `npm run test:release` (통합 시험과 전체 단위 시험)
- `npm run verify:repo`, `npm run verify:import-boundaries`, `npm run verify:pdfit`

## Chrome 인수

실제 Google Chrome과 Chrome용 Browser Use가 연결될 때 다음을 확인한다.

1. 책을 100%에서 연다. 캔버스 CSS 크기 × `devicePixelRatio`와 쪽 선명도를 확인한다.
2. 확대한다. detail 요청 DPI가 48 단위로 올라가고 쪽이 흐려지지 않는지 확인한다.
3. 확대 상태에서 축소한다. detail DPI가 192까지 내려가고 다시 선명하게 그려지는지 확인한다.
4. 배율을 바꾼 뒤(고배율 화면 또는 기기 픽셀 비율 흉내) 확대·쪽 넘김·글자 선택·클립이 맞는지 확인한다.
5. 콘솔 오류가 없는지 확인한다.

Browser Use에 연결할 수 없으면 실증 테스트를 미실행으로 기록한다.
