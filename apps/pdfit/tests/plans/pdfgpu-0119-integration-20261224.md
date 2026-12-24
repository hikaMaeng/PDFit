# PDFGPU 0.1.19 반영 계획 (2026-12-24)

## 요구

> 방금 pdfgpu가 버전업되어서 pdfit에 반영해야해. 계획부터 세우고 한번에 개발하여 반영 및 테스트 디플로이까지 진행한다.

## 바뀌는 점

고정 버전을 `0.1.18`(`67f8da08`)에서 `0.1.19`(`bf85ef49`)로 올린다.

- 뷰어 캔버스의 실제 픽셀 수가 `devicePixelRatio`를 따른다. 0.1.18은 CSS 크기만큼만 그려 고배율 화면에서 브라우저가 확대했다.
- 브라우저 확대나 모니터 이동으로 배율이 바뀌면 캔버스를 다시 맞춘다.
- 캔버스 한 변은 8192px까지다. 넘으면 배율을 낮춘다.

PDFit은 `pixelRatio`를 지정하지 않고 기본값을 쓴다. 주석, 북마크, 글자 선택, 캡처는 CSS 좌표를 쓰고 캔버스의 `width`·`height`를 읽지 않으므로 화면 코드는 고치지 않는다.

## 작업

1. PDFGPU `main`의 깨끗한 복제본에서 tarball을 만들고 `sync-pdfgpu.mjs`, `package.json`, 잠금 파일, 빌드 기록을 맞춘다.
2. PDFit 버전은 0.7.1을 유지하고 `release-contracts/pdfit/v0.7.1.json`의 PDFGPU 항목을 바꾼다.
3. 고정 산출물의 캔버스 크기 계산을 확인하는 시험을 `pdfgpu-integration.test.mjs`에 추가한다.
4. `main`에 커밋하고 Helios에 배포한다.

## 자동 시험

- PDFGPU 복제본의 단위 시험
- `npm run build`, `npm run test:pdfgpu`, `node --test packages/pdfit/tests/*.test.mjs`
- `npm run verify:repo`, `npm run verify:import-boundaries`, `npm run verify:pdfit`

## Chrome 인수 (운영 주소, 배포 뒤)

기준은 PDFGPU `docs/api.md`의 다음 문장이다.

> 합성 캔버스 backing store의 기기 픽셀 비율입니다. 레이아웃·타일 좌표는 CSS 픽셀을 유지하고 렌더러가 backing 해상도만 확대합니다.

1. 책이 열리고 캔버스 픽셀 크기가 CSS 크기 × `devicePixelRatio`와 같다. 배포 전 값과 비교한다.
2. 쪽 넘김, 확대, 두 쪽 보기에서 쪽이 제대로 그려진다.
3. 창 크기를 바꾸면 캔버스가 따라간다.
4. 글자 선택 영역과 클립 표시가 본문과 어긋나지 않는다.
5. 콘솔 오류가 없다.
