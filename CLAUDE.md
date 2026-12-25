# PDFit Claude Code 작업 안내

이 저장소는 Codex에서 운영해 온 프로젝트다. 규칙의 원본은 아래에서 불러오는 `AGENTS.md`와 `AGENTS.local.md`이고, 이 파일은 Claude Code에서 읽을 때 달라지는 점과 저장소 지도를 더한다. 규칙을 바꿀 때는 원본을 고친다.

@AGENTS.md
@AGENTS.local.md

## 개발은 이 PC, 배포는 Helios

이 프로젝트에서 가장 먼저 알아야 할 점이다.

| | 개발 PC (이 PC) | Helios (운영) |
| --- | --- | --- |
| 하는 일 | 소스 수정, 빌드, 시험, Git 커밋·푸시 | 운영 서비스 실행, 운영 데이터·비밀 보관, 백업 |
| 실행 형태 | `F:\dev\pdfit` 체크아웃 | Windows 네이티브 설치(Docker 아님) |

- 작업은 두 단계다. 기능은 이 PC의 개발 서버(`npm run dev`, `http://127.0.0.1:15293`)에서 만들고 시험하며, 운영 배포는 사용자가 지시할 때만 한다.
- 개발 서버는 운영 PostgreSQL과 NAS 서재를 그대로 쓴다. 클로즈 베타 사용자의 데이터와 같은 곳이므로 [안전 규칙](docs/15-development-server.md#안전-규칙)을 따른다.
- 이 PC에서 빌드나 `npm run deploy`를 해도 운영에는 반영되지 않는다. 운영 반영은 이 PC에서 `pdfit-helios-deploy` 스킬의 배포 스크립트를 실행하는 것이다.
- 개발 서버나 로컬 Docker, `localhost`의 결과를 운영 검증으로 보고하지 않는다. 배포 뒤에는 공개 주소에서 확인한다.
- 운영 상태와 로그, 데이터 문제는 Helios에서 확인한다. 이 PC의 `data/`나 로컬 DB는 운영 데이터가 아니다.
- 접속 주소와 설치 경로는 `AGENTS.local.md`에 있다.

## Codex 표현을 Claude Code에서 읽는 법

| 원본의 표현 | Claude Code에서 할 일 |
| --- | --- |
| Chrome용 Browser Use, 실제 Google Chrome 탭 | `mcp__claude-in-chrome__*` 도구. 연결할 수 없으면 실증 테스트를 미실행으로 기록한다. |
| Codex 내장 브라우저(`iab`) 금지 | 데스크톱 앱의 내장 브라우저(`mcp__Claude_Browser__*`)도 실증 검증에 쓰지 않는다. 전역 지침의 "헤드리스 브라우저 검증"보다 이 저장소의 Chrome 규칙이 우선한다. |
| Codex 지원 세션 정리 | 이 작업에서 띄운 Claude 하위 에이전트·세션만 정리한다. |
| 프로젝트 스킬 `.codex/skills/*` | `.claude/skills/`의 같은 이름 스킬이 원본을 읽어 온다. 아래 두 개는 예외다. |

`docker-compose-module-design`과 `monorepo-architecture-guard`는 같은 이름의 전역 Claude 스킬이 있고 내용이 다르다(전역 판은 pnpm·Verdaccio 전제, 이 저장소는 npm workspaces). 이 저장소에서는 `.codex/skills/<이름>/SKILL.md`를 직접 읽어 따른다.

`.codex/`, `.claude/`, `AGENTS.local.md`는 Git에서 제외한 로컬 파일이다. 다른 체크아웃이나 작업 트리에는 없을 수 있다.

## 지침이 서로 다를 때

- 운영 배포는 `AGENTS.local.md`의 Helios 네이티브 배포(`pdfit-helios-deploy`)다. `npm run deploy`와 `npm run deploy:standalone`은 Docker 배포를 명시적으로 요청받았을 때 쓴다. `docs/`와 README에는 Docker 기준 설명이 남아 있다.
- 배포 스크립트는 `main`이 깨끗할 때만 실행되고 푸시까지 한다. 버전 올리기(`-BumpPatch`)는 사용자가 지시할 때만 한다.

## 저장소 지도

npm workspaces 세 개와 Turbo로 구성한다(`package.json`의 `workspaces`).

| 경로 | 맡은 일 |
| --- | --- |
| `packages/pdfit` | 서재·뷰어 React UI, 서버 라우터와 작업기, PostgreSQL 어댑터, PDFGPU(WebGPU/PDFium) 뷰어 |
| `packages/pdfit-bot2` | 화면의 봇(Bot2). 도구 목록은 `src/common/actions.ts`. 화면 조작을 바꾸면 액션도 함께 고친다. `server/book-bot`에는 뉴런 로봇과 목차 OCR만 남았다 |
| `apps/pdfit` | 앱 조립: 진입점, 계정·인증, 공유, Drive, 설정, 계정별 워크스페이스, Docker 자산 |
| `scripts/`, `release-contracts/` | 빌드·배포·검증 스크립트, 버전별 PDFGPU 고정 기록 |
| `docs/` | 전체 문서(`docs/README.md`가 목차) |

- 서버 진입점: `apps/pdfit/src/server/index.ts`. 요청의 인증 세션으로 계정을 고르고 `runtime/workspace.ts`가 계정별 DB와 라우터를 조립한다.
- 화면 진입점: `apps/pdfit/src/front/main.tsx`(서재·설정), `viewer-main.tsx`(`/viewer`).
- 공용 라우터 조립: `packages/pdfit/src/server/bootstrap/createCommonRouters.ts`.
- 통신 규약: `packages/pdfit/src/common/protocol/<기능>/`. 새 규약을 내보내려면 `packages/pdfit/package.json`의 `exports`에도 넣는다.
- 프런트 상태: `packages/pdfit/src/front/model/`. 번역 문구: `packages/pdfit/src/front/i18n/`(`*Messages.ts`, `catalog/*.json`).
- `apps/service`, `packages/service_domain`은 Git에서 제외한 비공개 Pro 코드다. 작업 범위에 넣지 않고 공개 커밋·이미지에 섞지 않는다.

## 자주 쓰는 명령

| 명령 | 용도 |
| --- | --- |
| `npm run dev` | 개발 서버(`-- --no-build`, `-- --check`, `-- --stop`) |
| `npm run build` | PDFGPU 동기화, 릴리스 계약 확인, 전체 빌드와 기본 시험 |
| `npm run build:pdfit` | 앱과 두 패키지만 빌드하고 기본 시험 |
| `npm run verify:repo` | workspace 목록, import 경계, Compose, 필수 문서 검사(`docker compose config` 실행 필요) |
| `npm run verify:pdfit` | 서비스·뷰어 빌드 산출물 검사 |
| `npm run test:bot2` | Bot2 규약·서버·액션 시험 |
| `npm run test:integration` | 임시 PostgreSQL 컨테이너를 띄우는 통합 시험(로컬 Docker 필요) |
| `npm run test:pdfgpu`, `test:tasks`, `test:ocr`, `test:outline` 등 | 영역별 시험 |

시험 다수가 `dist`를 불러온다. 소스를 고친 뒤에는 해당 workspace를 먼저 빌드한다.

## 놓치기 쉬운 계약

- LLM 요청에 출력 토큰 상한 파라미터를 넣지 않는다(`AGENTS.md`).
- `@pdfgpu/core`는 `packages/pdfit/vendor/`의 고정 tarball을 쓴다. `PDFGPU_REFRESH=1`은 의도적으로 다시 만들 때만 쓴다.
- 문서 위치: 계획 `apps/pdfit/tests/plans/`, 보고 `apps/pdfit/tests/reports/`, 화면 증거 `test/YYYYMMDD/<실행>/`(Git 제외). 사용자에게 보이는 변경은 `CHANGELOG.md`의 `[Unreleased]`에 적는다.
- 리팩터링 진행 기록은 `docs/11-refactoring-plan.md`, 작업별 오류 처리 기준은 `docs/12-architecture-review.md`다.
- 원격: `origin`(GitHub 공개 저장소), `gitlab`(사내 미러). 전달 브랜치는 `main`.

## 여러 세션이 함께 쓰는 체크아웃

Codex와 Claude 세션이 같은 `F:\dev\pdfit`을 동시에 쓸 수 있다.

- 작업 전에 `git status`를 확인한다. 자기가 만들지 않은 미커밋 변경은 되돌리거나 함께 커밋하지 않는다. 커밋은 경로를 지정해서 한다.
- 다른 세션의 변경이 있는 상태에서 브랜치를 전환하거나 `reset --hard`, `clean`, `restore`, `stash`를 쓰지 않는다.
- 별도 작업이 필요하면 작업 트리를 따로 만든다. 지우기 전에는 절대 경로, 브랜치, 커밋, clean 상태를 확인한다.
