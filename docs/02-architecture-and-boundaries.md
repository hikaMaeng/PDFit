# Architecture And Boundaries

## Shared package

`packages/pdfit` exports client service/viewer entries, the common server bootstrap, PostgreSQL metadata, and shared types. It owns the common route factories and WebGPU/PDFium viewer implementation.

Hosted storage variants also use the common server bootstrap, request-scoped
metadata router assembly, remote-library HTTP router, upload validation, and
byte-range parser. They provide storage/account adapters rather than a second
PDFit server implementation.

### 공유 패키지의 import 검사

`npm run verify:import-boundaries`는 `packages/pdfit/src`를 검사한다. `verify:repo`에도 같은 검사가 포함되어 있다. 독립 명령은 Docker와 Pro 체크아웃 없이 실행한다.

`server`와 `front`·`client` 사이의 참조, `shared`에서 이 세 계층으로 향하는 참조, `common/protocol` 밖을 향하는 프로토콜의 참조를 차단한다. 기존 `shared/index.ts`의 인라인 `PageEditJournal` 타입 참조 한 곳을 허용한다. TypeScript로 해석할 수 있는 리터럴 경로가 검사 대상이다.

## Integrated app

`apps/pdfit` owns application composition:

* `src/front/main.tsx`: service UI with library and Settings navigation
* `src/front/viewer-main.tsx`: dedicated PDF viewer entry
* `src/server/index.ts`: one Express process, one PostgreSQL pool, and all routes
* `src/server/services/settingsStore.ts`: AI server settings persistence
* `docker/`: one runtime image with PostgreSQL, pgvector, and text search extensions

The service and viewer remain separate browser entrypoints but share one app package, one image, one port, and one data root.

## Forbidden structures

* `apps/free` or `apps/pro` deployable app modules
* `pdfit-free` or `pdfit-pro` Compose services
* runtime edition branching
* a second app-specific dist contract
* a separate PostgreSQL container for this application
