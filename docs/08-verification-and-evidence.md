# Verification And Evidence

## 빌드와 정적 검사

1. `npm run sync:pdfgpu`
2. `npm run verify:release-contract`
3. `npm run build`
4. `npm run verify:repo`
5. `npm run verify:pdfit`
6. `npm run test:pdfgpu`

`verify:pdfit`은 Free의 서비스·뷰어 진입점과 빌드 산출물을 검사한다.

The sync report is `packages/pdfit/vendor/pdfgpu-build.json`. It must identify
the committed `@pdfgpu/core` source SHA, package version, and tarball SHA-256.
The immutable release record is selected from
`release-contracts/pdfit/v<PDFit-version>.json`; it must identify the same
PDFit and PDFgpu versions and is checked by the build and repository verification
commands.

## PostgreSQL 통합 테스트

Node.js 22.10 이상과 로컬 Docker 엔진을 사용한다. `npm ci` 후 `npm run test:integration`을 실행한다. 공유 패키지와 Free 서버를 빌드하고 `pgvector/pgvector:pg17` 이미지로 루프백의 임시 포트에 PostgreSQL을 띄운다. 공유 패키지와 Free의 테스트 파일에서 각각 PostgreSQL 시험 환경 변수 이름을 찾아 대상에 넣는다. 명령은 새 DB 주소를 사용하며 시험이 건너뛰어지면 실패한다. 실행이 끝나면 시험 컨테이너와 임시 DB 볼륨을 제거한다.

## Chrome 실증 테스트

1. [개발 서버](15-development-server.md)에서 `npm run dev`로 시험한다. 사용자가 독립 Docker 배포를 지시한 경우에만 `npm run deploy:standalone`을 실행한다. 이때 데이터를 수정하는 시나리오는 별도 Compose 프로젝트와 시험 서재에서 실행한다.
2. Browser Use로 실제 Google Chrome 탭을 열고 대상 URL로 이동한다. 해당 [기능별 계획](../apps/pdfit/tests/plans/)이나 [인수 시험](../apps/pdfit/tests/plans/free-acceptance-matrix-20260416.md)의 동작을 화면에서 수행한다.
3. 화면 결과, 오류 메시지, 재조회나 새로고침 뒤의 상태를 확인한다. 화면 조작에서 발생한 요청은 Chrome 네트워크 기록에서 확인한다. 지연이나 실패 응답이 필요하면 격리 서비스에서 시험 조건을 준비한다.
4. Chrome 또는 Browser Use에 연결할 수 없거나 시험 조건을 마련할 수 없으면 결과를 미실행으로 기록한다.

보고서에는 대상 URL, Chrome과 Browser Use 사용 여부, 수행한 동작과 결과, 오류, Docker 상태를 기록한다. 화면 증거는 `test/YYYYMMDD/<run>/`, 계획과 보고서는 각각 `apps/pdfit/tests/plans/`와 `apps/pdfit/tests/reports/`에 둔다. SMB 서재를 시험할 때는 Chrome에서 시험 파일이 열리는지 확인한다.

## PDFGPU 릴리스

`sync:pdfgpu` verifies and uses the committed pinned tarball by default. Maintainers
must set `PDFGPU_REFRESH=1` only when intentionally rebuilding that artifact from the
clean sibling source repository; the resulting release contract hash must then be
reviewed explicitly.
