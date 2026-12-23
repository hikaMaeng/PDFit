# Architecture And Boundaries

## Shared package

`packages/pdfit` exports client service/viewer entries, the common server bootstrap, PostgreSQL metadata, and shared types. It owns the common route factories and WebGPU/PDFium viewer implementation.

The filesystem, PDF cache, and Drive adapter use the same HTTP byte-range parser.

## Bot2 package

`packages/pdfit-bot2` owns the new assistant's frontend, protocol, execution and storage. The PDFit app supplies account-scoped model and search adapters. The viewer provides a feature-neutral extension interface. Bot2 has its own import boundary check and no dependency on the original book Bot.

### 앱과 공유 패키지의 import 검사

`npm run verify:import-boundaries`는 `packages/pdfit/src`와 `apps/pdfit/src`를 검사한다. 공유 패키지에서 앱으로 향하는 참조도 차단한다. `verify:repo`에도 같은 검사가 포함되어 있다. 독립 명령은 Docker 없이 실행한다.

`server`와 `front`·`client` 사이의 참조, `shared`에서 이 세 계층으로 향하는 참조, `common/protocol` 밖을 향하는 프로토콜의 참조를 차단한다. 기존 `shared/index.ts`의 인라인 `PageEditJournal` 타입 참조 한 곳을 허용한다. TypeScript로 해석할 수 있는 리터럴 경로가 검사 대상이다.

## Integrated app

`apps/pdfit` owns application composition:

* `src/front/main.tsx`: service UI with library and Settings navigation
* `src/front/viewer-main.tsx`: dedicated PDF viewer entry
* `src/server/index.ts`: one Express process, a control database pool and account workspaces with their own pools
* `src/server/services/settingsStore.ts`: AI server settings persistence
* `docker/`: one runtime image with PostgreSQL, pgvector, and text search extensions

The service and viewer remain separate browser entrypoints but share one app package, one image, one port, and one data root.

## Forbidden structures

* runtime edition branching
* a second app-specific dist contract
* a separate PostgreSQL container for this application

[개편 전후 변경 이력과 작업별 오류 처리 기준](12-architecture-review.md)
