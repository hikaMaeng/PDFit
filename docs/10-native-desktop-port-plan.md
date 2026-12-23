# PDFit Windows·macOS 데스크톱 포팅 계획

2026-11-29 · PDFit Free 소스와 공개 자료 검토. 첫 설치 대상은 Windows 11 x64와 macOS Apple Silicon으로 잡는다. Windows ARM64와 Intel Mac은 PDF 엔진, 런타임, 설치 패키지를 각 아키텍처의 실제 기기에서 검증한 뒤 추가한다.

**첫 단계는 PDFit Free 서비스의 비Docker 설치다.** Windows·macOS에서 기존 Node/Express와 PostgreSQL 17·pgvector를 사용자 전용 프로세스로 운영한다. 기존 웹 UI를 시험 화면으로 삼아 검색·OCR·파일 작업·데이터 이관까지 확인한다. 이 단계의 결과물은 네이티브 PDF 뷰어 도입 판단에 필요한 서비스 배포판이다.

| 목표 | 재검토 후 판단 |
| --- | --- |
| Docker 없이 기존 Free 기능 제공 | 가장 현실적인 경로. 두 OS에서 PostgreSQL 바이너리·확장·OS 파일 작업과 설치 수명 주기를 재현해야 한다. 공식 배포 경로는 있으나 PDFit과 결합한 설치는 미검증이다. [Windows 바이너리](https://www.postgresql.org/download/windows/) · [macOS 배포 경로](https://www.postgresql.org/download/macosx/) |
| WebView 없는 네이티브 PDF 화면 | 서비스 검증 후 별도 시제품. 기존 API를 쓰는 뷰어부터 비교하면 서비스와 화면을 동시에 다시 쓰는 비용을 줄인다. 전체 라이브러리·설정 화면 이식은 시제품 결과와 화면별 기능 목록으로 별도 산정한다. |
| PostgreSQL 프로세스까지 제거 | 장기 연구. 현재 PostgreSQL은 데이터와 함께 검색·잠금·이벤트 간 정합성을 맡는다. 설치형 Free는 기존 PostgreSQL 저장소를 사용한다. |

Free의 로컬·USB·SMB 사용을 대상으로 한다. 기존 서버가 있는 사용자를 위한 별도 네이티브 클라이언트도 가능하다. 이 경우 파일 내용은 서버 스트리밍 계약으로 읽고 검색·OCR·PG는 서버에서 실행한다.

## 포팅에 걸리는 현재 코드

| 경계 | 소스에서 확인한 내용 | 데스크톱에서 할 일 |
| --- | --- | --- |
| 설치 | CLI가 `docker info`를 확인한다. 이식형 ZIP도 Linux Docker 이미지를 가져온다. [CLI](../bin/pdfit.mjs#L73) · [ZIP 생성](../scripts/release-stage.mjs#L453) | Free 소스에 네이티브 빌드·설치 경로 추가 |
| 서비스 수명 | Free 진입점이 PostgreSQL 연결, 설정·임베딩 초기화, Express 실행까지 맡는다. 공용 조립부는 감시기와 작업 스케줄러를 만든다. [Free 진입점](../apps/pdfit/src/server/index.ts#L47) · [서버 조립](../packages/pdfit/src/server/bootstrap/index.ts#L62) · [공용 라우터](../packages/pdfit/src/server/bootstrap/createCommonRouters.ts#L104) | 앱 시작·종료와 서버 생성 분리. 파일 감시, 작업 큐, DB 연결의 종료 순서 노출 |
| 저장·검색 | `MetadataStore`는 여러 라우터가 쓰는 계약이다. 공용 서버와 Free 설정·임베딩에도 `pg` 및 PostgreSQL 전용 SQL이 남아 있다. [저장소 계약](../packages/pdfit/src/shared/index.ts#L71) · [설정](../apps/pdfit/src/server/services/settingsStore.ts#L64) · [임베딩 저장소](../packages/pdfit/src/server/embedding/store.ts#L37) | 기존 `pg` 연결, 스키마, 쿼리, 트랜잭션을 유지한 채 OS 런타임을 교체 |
| 뷰어 | WebGPU 진입점과 PDF.js 대체 경로가 있다. 고정된 `@pdfgpu/core` 0.1.17의 래스터 공급자도 `ImageBitmap`·Canvas 등 브라우저 타입을 돌려준다. [WebGPU 경로](../packages/pdfit/src/front/components/PdfGpuViewer/index.tsx#L223) · [PDF.js 경로](../packages/pdfit/src/front/components/PdfViewer/index.tsx#L363) · [버전 고정](../packages/pdfit/vendor/pdfgpu-build.json) | PDF 렌더링·입력·오버레이를 네이티브로 구현. 페이지 배치, 좌표와 저장 계약은 테스트 자료로 재사용 |
| 파일 | `BOOKS_ROOT`와 책의 폴더·파일명이 메타데이터 연결에 쓰인다. 감시기는 `fs.watch`를 사용한다. 파일 이동은 Linux의 `mv`와 다른 OS의 하드링크 경로로 갈린다. [파일 감시](../packages/pdfit/src/server/services/watcher.ts#L111) · [파일 이동](../packages/pdfit/src/server/services/libraryFileOperation.worker.ts#L36) | Windows UNC·이동식 드라이브와 macOS 마운트를 OS 경로로 연결. 하드링크를 지원하지 않는 NAS·exFAT에서 파일 작업 검증 |

### PostgreSQL이 맡는 동작

커밋 `f177dc7`의 Free 설정, 공용 PostgreSQL, 임베딩 저장·스키마 코드에서 이름이 고정된 `CREATE TABLE IF NOT EXISTS` 선언 30개와 트리거 선언 8개를 셌다. 모델마다 생성하는 벡터 테이블은 30개에 포함되지 않는다. 숫자는 소스 선언 기준이다.

| DB 동작 | 교체 시 함께 재현할 동작 |
| --- | --- |
| 검색용 생성 열·GIN, `ts_headline`, 목차와 OCR 투영 트리거 | 문서 교체 시 옛 OCR 제거, 한글 검색 결과·정렬·강조, 목차 변경 반영. 현재 본문 검색 설정은 `pg_catalog.simple`이다. [검색 SQL](../packages/pdfit/src/server/postgres/contentSearch.ts) |
| `pg_advisory_xact_lock`, `PL/pgSQL` 트리거와 revision 시퀀스 | 여러 요청이 같은 책의 클립을 편집할 때 집계 수와 변경 순서 일치. [클립 집계](../packages/pdfit/src/server/postgres/bookClipCounts.ts) |
| 임베딩 원문 트리거, 작업 lease, `FOR UPDATE SKIP LOCKED`, pgvector HNSW | OCR·코멘트의 변경·삭제를 검색에서 반영. 여러 작업의 중복 방지, 모델 전환 중 이전 작업 결과 차단, 재시작 후 재처리. [임베딩 스키마](../packages/pdfit/src/server/embedding/schema.ts) · [작업 저장소](../packages/pdfit/src/server/embedding/store.ts) |
| 설정 API와 임베딩의 공용 트랜잭션 | 외부 모델 확인이 끝나기 전에 설정이 바뀌면 이전 전환을 취소. [기본 모델 변경 API](../apps/pdfit/src/server/routes/settings.ts#L44) |
| 파일 작업 행과 작업 풀 | 앱이 파일 이동 중 종료된 뒤 디스크와 DB를 다시 맞춤. 표지와 책의 연결도 대조. [작업 트랜잭션](../packages/pdfit/src/server/postgres/libraryFileOperations.ts) · [작업 서비스](../packages/pdfit/src/server/services/libraryFileOperations.ts) |

현행 Free 설치에는 `textsearch_ko`가 있다. 읽기 전용 `pg_depend` 조회에서 이 확장의 구성원을 참조하는 외부 DB 객체는 관찰되지 않았다. Free 소스 검색에서도 호출은 찾지 못했다. 다른 설치의 원본에는 별도 참조나 설정이 있을 수 있으므로 확장을 뺀 복원과 한글 검색 회귀를 통과한 뒤 패키지에서 제외한다. [Docker 설치](../apps/pdfit/docker/entrypoint.sh#L28) · [검색 구성](../packages/pdfit/src/server/postgres/contentSearch.ts)

## 브라우저 없이 화면을 그리는 후보

평가 대상은 PDF 타일을 붙인 실제 앱이다. 빈 창 데모는 런타임의 출발 크기만 보여 준다. SwiftUI/AppKit, WinUI 3, wxWidgets는 OS 위젯을 제공한다. 자체 렌더러를 쓰는 후보도 네이티브 창과 파일 대화상자를 연다.

| 후보 | PDFit에서 얻는 것 | 판단 전에 확인할 것 |
| --- | --- | --- |
| **Lynxtron / ReactLynx** | 2026년 4월 Lynx 3.7에서 Windows·macOS를 공식 지원했다. 9월에는 데스크톱 호스트 Lynxtron이 공개됐다. React 계열 컴포넌트와 TypeScript를 지원한다. PDF 화면에는 C++ 확장과 네이티브 텍스처를 쓴다. | MUI·React DOM·브라우저 이벤트는 화면을 다시 그려야 한다. CEF를 뺀 패키지, 한글 입력·스크린리더, PDF 표면과 팝업의 합성·포커스, Node-API 모듈 ABI와 워커 로딩을 양쪽 OS에서 입증한다. [데스크톱 발표](https://lynxjs.org/3.7/blog/lynx-3-7.html) · [Lynxtron 발표](https://lynxjs.org/next/blog/lynxtron) · [이식 안내](https://lynxjs.org/lynxtron/learn/migrating-from-electron) |
| **Avalonia** | MIT 기반 C#·XAML UI와 Skia. Windows UI Automation과 macOS NSAccessibility 연동이 문서화돼 있다. 공식 배포 가이드에 Native AOT와 일반 self-contained 빌드가 있다. | .NET/Skia/PDFium까지 포함한 크기, 첫 창과 확대 응답, 네이티브 표면 위 텍스트 접근성, AOT·trimming 호환성을 확인한다. TypeScript 서비스는 자식 프로세스로 재사용한다. [지원 플랫폼](https://docs.avaloniaui.net/docs/supported-platforms) · [접근성](https://docs.avaloniaui.net/docs/app-development/accessibility) · [Native AOT](https://docs.avaloniaui.net/docs/deployment/native-aot) |
| **Slint** | Rust·선언형 UI. 1.19.1 릴리스와 이미지·외부 텍스처 API가 있어 추가 경량 후보에 적합하다. | 현재 WGPU 텍스처 API 일부는 `unstable` 기능이다. 기준 구현은 타일 비트맵으로 잡고 복사·업로드 비용을 잰다. 배포 방식을 정할 때 GPLv3 또는 Royalty-Free 조건과 고지 문구를 확인한다. [릴리스](https://github.com/slint-ui/slint/releases/tag/v1.19.1) · [이미지 API](https://docs.rs/slint/latest/slint/struct.Image.html) · [라이선스 옵션](https://slint.dev/pricing) |
| Iced | MIT, Rust 모델·메시지 구조와 wgpu 셰이더로 PDF 표면을 만들기 좋다. 0.14.0에 IME 지원이 들어갔다. | 스크린리더 접근성 구현이 별도 upstream 이슈로 남아 있어 첫 제품 후보에서는 후순위다. [릴리스](https://github.com/iced-rs/iced/releases/tag/0.14.0) · [셰이더 API](https://docs.rs/iced/latest/iced/widget/shader/index.html) · [접근성 이슈](https://github.com/iced-rs/iced/issues/552) |
| GPUI / GPUI CE | Zed가 쓰는 Rust GPU 프레임워크. macOS Metal, Windows Win32·DirectWrite 경로가 있다. GPUI Kit가 공용 위젯을 제공한다. | upstream은 pre-1.0이다. 위젯·PDF 접근성, 고정 버전 유지, CE 포크를 쓸 경우 공급망과 포크 유지 비용을 확인한다. [GPUI](https://github.com/zed-industries/zed/blob/main/crates/gpui/README.md) · [크레이트 라이선스](https://github.com/zed-industries/zed/blob/main/crates/gpui/Cargo.toml) · [GPUI CE](https://github.com/gpui-ce/gpui-ce) · [GPUI Kit](https://github.com/longbridge/gpui-kit) |

Lynxtron 공식 `v0.0.31` 런타임 ZIP은 Windows x64 33.6 MB, macOS arm64 22.7 MB, macOS x64 24.4 MB다. 같은 릴리스의 별도 CEF WebView ZIP은 각각 153 MB, 120 MB, 127 MB다. CEF 제외 빌드의 파일 목록과 로드 모듈을 검사한다. 이 크기는 upstream ZIP에서 읽은 값이며 PDFium·서비스·OCR 자원을 넣은 PDFit 설치 크기와 실제 메모리는 실측 항목이다. [공식 릴리스 파일](https://github.com/lynx-family/lynxtron/releases/expanded_assets/v0.0.31) · [패키징 API](https://lynxjs.org/lynxtron/api/@lynx-js/lynxtron-builder/)

### 추가 조사 후보

| 계열 | 확인한 내용과 선정 판단 |
| --- | --- |
| **zgui, Freya, Xilem, Floem, Makepad** | zgui는 CSS를 쓰는 Rust GPU 렌더러로 IME·접근성을 명시한다. Freya는 Skia, Xilem은 실험 중인 Linebender UI, Floem은 Lapce 계열의 네이티브 UI, Makepad는 플랫폼별 GPU 백엔드를 쓴다. PDF 타일·팝업·한글 입력·스크린리더를 함께 통과한 설치형 근거가 나오면 비교 대상을 넓힌다. [zgui](https://github.com/zortax/zgui) · [Freya](https://github.com/freya-rs/freya) · [Xilem](https://github.com/linebender/xilem) · [Floem](https://github.com/lapce/floem) · [Makepad](https://github.com/makepad/makepad) |
| **GOUI, Viva, Tela, Raven** | 최근 공개 사례 중 GOUI는 Win/mac 데모, Viva는 Win32/D3D11과 Cocoa/Metal, Tela는 CGo 없는 Go 빌드, Raven은 C11과 Vulkan 계열을 내세운다. 데모 크기가 작은 후보들이다. PDF 텍스트 선택·입력 조합·접근성·배포 유지 비용을 확인하기 전에는 제품 일정에 넣지 않는다. [GOUI](https://github.com/golang-gui/goui) · [Viva](https://github.com/vivaui/viva) · [Tela](https://telaui.dev/) · [Raven](https://oscar-soirey.github.io/Raven/index.html) |
| **egui, Fyne, Gio, wxWidgets, FLTK** | egui·Gio의 즉시 모드 UI는 PDF 표면과 벤치 도구에 쓰기 쉽다. Fyne은 Go 위젯, wxWidgets는 OS 위젯, FLTK는 경량 C++ 툴킷을 제공한다. PDFit 라이브러리 UI를 옮길 때 타입과 화면 코드를 새로 써야 하므로 첫 비교에서는 뺀다. [egui](https://github.com/emilk/egui) · [Fyne](https://github.com/fyne-io/fyne) · [Gio](https://gioui.org/) · [wxWidgets](https://github.com/wxWidgets/wxWidgets) · [FLTK](https://www.fltk.org/) |
| **Qt PDF, Flutter, Compose Desktop, React Native** | Qt는 PDF 뷰 모듈이 있어 구현량을 줄일 후보지만 Qt 모듈별 라이선스와 배포 크기를 확인해야 한다. Flutter는 자체 엔진, Compose Desktop은 JVM 계열 배포, React Native는 Windows·macOS 플랫폼 프로젝트와 별도 PDF 네이티브 모듈이 필요하다. [Qt PDF](https://doc.qt.io/qt-6/qtpdf-index.html) · [Flutter Desktop](https://docs.flutter.dev/platform-integration/desktop) · [Compose Multiplatform](https://kotlinlang.org/compose-multiplatform/) · [React Native 플랫폼](https://reactnative.dev/docs/out-of-tree-platforms) |
| **Dioxus Blitz, OS별 UI, WebView 래퍼** | Blitz는 Rust HTML/CSS 렌더러로 실험할 만하며 현재 PDFit의 React DOM·MUI·WebGPU 호환 근거는 별도로 필요하다. SwiftUI/AppKit과 WinUI 3를 각각 작성하면 OS 통합은 직접 제어할 수 있고 화면 유지 비용은 두 배포 대상에 생긴다. Tauri·Wails·Neutralino는 OS WebView를 쓰므로 네이티브 앱 후보에서 제외한다. [Blitz](https://github.com/DioxusLabs/blitz) · [SwiftUI](https://developer.apple.com/swiftui/) · [Windows App SDK](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk/) · [Tauri](https://tauri.app/reference/webview-versions/) · [Wails](https://github.com/wailsapp/wails) · [Neutralino](https://neutralino.js.org/docs/) |

## 데스크톱의 구성

1. **창과 서비스.** 프레임워크가 정해지기 전에 지원 버전 Node와 PostgreSQL을 관리하는 런처를 검증한다. 데이터 폴더별 인스턴스 하나가 서비스·스케줄러·DB를 소유하고 두 번째 창은 같은 서버에 접속한다. 창 닫기와 작업을 멈추는 앱 종료는 별도 동작이다. 네이티브 UI는 공용 [API DTO](../packages/pdfit/src/common/protocol/)와 작업 이벤트를 사용한다. 로컬 API는 `127.0.0.1`에 한정하고 Host/Origin과 CORS, 실행별 인증값을 검증한다. 런처는 HTTP 요청 수신을 먼저 멈추고 감시기·작업 풀·DB 연결과 PostgreSQL을 순서대로 종료한다.
2. **PDF 엔진.** [PDFium](https://pdfium.googlesource.com/pdfium/)을 버전·해시·라이선스 고지와 함께 패키징한다. 비교 시제품은 페이지 텍스트·글자 영역, 목차, 회전·CropBox를 읽는다. 암호 입력도 지원하고 화면에 보이는 타일부터 작은 캐시로 그린다. 파서와 렌더링 작업은 UI 밖에서 다룬다. 알 수 없는 PDF 열기, 취소, 충돌 복구와 파서 업데이트를 검증한다. PDF 스크립트 실행 없는 빌드를 기준으로 삼는다. 공통 엔진의 macOS 구동에 문제가 있으면 macOS의 [PDFKit](https://developer.apple.com/documentation/pdfkit)으로 비교한다. [PDFium 빌드 목록](https://github.com/bblanchon/pdfium-binaries) · [Rust 바인딩](https://github.com/ajrcarey/pdfium-render)
3. **뷰어 동작.** 공용 테스트에서 쪽 번호 기준, 낱장·펼침 짝, 확대 기준점, 찾아가기, 선택 사각형과 주석 좌표를 고정한다. 네이티브 쪽에서는 타일 렌더링과 주석·클립 오버레이를 각각 합성한다. 스캔 PDF의 OCR 텍스트와 원래 텍스트 레이어도 같은 좌표 계약으로 다룬다. [쪽 짝 로직](../packages/pdfit/src/front/viewer/spreadPairing.ts) · [좌표 변환](../packages/pdfit/src/front/annotation/coordinates.ts) · [주석 저장](../packages/pdfit/docs/annotation-persistence.md)
4. **데이터와 라이브러리 경로.** DB·설정·클립을 Windows의 `%LOCALAPPDATA%\PDFit` 또는 macOS의 `~/Library/Application Support/PDFit` 아래에 저장한다. 책은 사용자가 선택한 경로에 둔다. 썸네일·색인과 사용자 원본을 구분한다. 기존 상대 책 ID는 유지하고 Docker의 절대 경로를 OS 경로로 재매핑한다. NFC/NFD와 대소문자 충돌, UNC와 `/Volumes`, 재연결 때 경로가 바뀐 USB·SMB를 검증한다. 파일 이동은 목적지 덮어쓰기 방지, 중간 실패 후 복구, 파일 시스템 간 이동을 테스트한다. SMB 감시가 실패하면 재스캔으로 갱신한다. 연결이 끊겨도 기존 카탈로그·썸네일은 읽힌다.
5. **로컬 런타임.** Docker와 같은 Node 주 버전에서 네이티브 `sharp`·`@napi-rs/canvas`, PDF·OCR WASM 자원, 워커 스크립트와 토크나이저를 검증한다. 앱이 시작한 자식 프로세스만 관리한다. 준비 상태에는 HTTP 응답과 함께 DB 연결·스키마·필수 확장·라이브러리 접근 상태를 포함한다. Free의 스케줄러와 워커 풀을 재사용하고 강제 종료 후 필요한 작업이 재개되는지 확인한다.

### DB 선택과 기존 데이터 이관

| 선택지 | 일정과 조건 |
| --- | --- |
| **앱 전용 PostgreSQL 17 + pgvector** | 1차 설치 경로. Windows는 재배포용 PG 바이너리와 동일 빌드 대상용 pgvector DLL을 고정한다. macOS는 arm64 바이너리, 동적 라이브러리와 서명·공증을 확인한다. 두 OS에서 `initdb`, `pg_ctl`, `pgcrypto`, `vector`, 비관리자 실행과 DB 복구를 확인한다. 패키지·DB 포트·데이터 폴더는 이 앱이 소유한다. [pgvector 설치](https://github.com/pgvector/pgvector#installation) · [pg_ctl](https://www.postgresql.org/docs/17/app-pg-ctl.html) |
| **PGlite + pgvector** | 1차 출시 이후 검토할 후보. 단일 연결이므로 현재 `pg.Pool`의 트랜잭션과 동시 처리를 그대로 가정할 수 없다. 소켓 다중화 역시 한 연결 위에서 동작한다. 전체 스키마 복원, 설정·OCR·검색·배치 동시 실행, 작업 임대와 timeout, 강제 종료 복구를 비교해 손실과 절감 폭을 확인한다. [단일 연결](https://pglite.dev/docs/) · [소켓 다중화](https://pglite.dev/docs/pglite-socket) · [확장](https://pglite.dev/extensions/) |

- PostgreSQL끼리는 `pg_dump`/복원을 사용한다. 원본의 확장·버전과 백업/복원 순서를 먼저 기록한다. 다른 DB로 옮길 때는 버전 있는 논리 내보내기로 책 ID, 태그·태그 폴더, 읽기 위치·뷰어 설정, 주석·클립, 책 코멘트·목차·OCR 수정, Book Bot 기록을 이관한다. AI 인증정보는 내보내기에서 제외한다. 새 환경에서 자격 증명을 다시 입력한다. [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)
- 대상 DB와 클립 파일을 임시 위치에 복원하고 레코드 수, 참조 관계, 첨부 해시, 실제 책 열기를 대조한다. 메타데이터와 사용자 파일이 맞으면 라이브러리를 바꾼다. 썸네일과 재생성 가능한 검색 색인은 후속 작업으로 다시 만든다. 이관을 재실행해 중복 여부를 확인한다. 이관 실패 시 기존 실행 환경으로 복귀하는 절차도 검증한다.

## 구현 순서와 통과 조건

| 순서 | 산출물 | 통과 조건 |
| --- | --- | --- |
| 1. 서비스 실행 가능성 확인 | 신규 프로필에 압축 해제한 Windows x64·macOS arm64 PostgreSQL 17, pgvector, 기존 Free 빌드 | Docker와 전역 Node·DB 없이 시작. `pgcrypto`·`vector` 설치와 앱 스키마 초기화, 로컬 책 열기와 쓰기, OCR 작업·색인·벡터 검색·설정 재로딩을 같은 소스로 검증. 재현에 실패하면 원인을 먼저 잡고 UI 작업을 보류한다. |
| 2. 기존 Free 기능 검증 | OS별 설치 패키지, 서비스 수명 관리, 이관 도구, 공통 회귀 결과 | 기존 웹 UI/API로 읽기 위치·주석·태그·목차, OCR·의미 검색·Book Bot, 2개 창, PDF 교체와 인덱스 무효화, 파일 이동 중 종료 복구, USB·SMB 재연결과 Docker 데이터 논리 복원을 확인. `pg_dump`/복원과 기존 환경 복귀를 두 OS에서 연습한다. [기존 임베딩 시험](../apps/pdfit/tests/reports/embedding-search/20261128_001226.md) |
| 3. 선택형 네이티브 뷰어 검증 | 같은 PDFium을 붙인 Lynxtron·Avalonia 시제품, 필요 시 Slint | 공급원은 같은 검증된 서비스로 고정한다. 한글 IME·스크린리더·두 개 창·주석·텍스트 선택을 실측한다. 브라우저 모듈 없이 동작하고 설치 비용이나 보는 경험에서 측정 가능한 이점이 나오면 뷰어부터 진행한다. 라이브러리·설정까지 옮길 범위와 일정은 이 단계에서 확정한다. |
| 4. 공개 배포 | Windows 서명 설치 파일, macOS 서명·공증 DMG | 공식 대상 OS의 깨끗한 실제 기기에서 설치·업데이트·중단 복구·제거·재설치. 제거 시 데이터 보존. 서명·해시·의존성 목록을 설치 파일마다 검증 |

Windows는 사용자 권한의 서명된 `.exe` 설치 프로그램부터 검토하고 MSIX는 파일 연결과 자식 프로세스 제약을 검증한 뒤 결정한다. macOS는 `.app`을 `.dmg`로 배포하고 내부 실행 파일과 라이브러리를 서명한 뒤 공증 및 stapling을 한다. 실행 파일 업데이트와 DB 마이그레이션을 따로 기록한다. 이전 앱으로 돌아갈 때는 호환 DB 또는 백업을 선택한다. [Microsoft 서명 문서](https://learn.microsoft.com/en-us/windows/msix/package/signing-package-overview) · [Apple 공증 문서](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/)

### 경량 여부를 재는 방법

- **동일 부하.** Windows x64와 Apple Silicon 실기에서 각각 같은 한글 텍스트 PDF, 1,000쪽 스캔 PDF, 1 GB급 PDF와 10,000권 목록을 쓴다. 첫 설치 후 실행과 재실행은 별도로 측정한다. 후보별 릴리스 빌드에서 시작·열기는 20회 반복하고 p50/p95를 남긴다. Docker+브라우저 기준선은 Docker VM까지 포함한 수치와 앱 프로세스 수치를 구분해서 기록한다.
- **측정 범위.** 먼저 Node·PostgreSQL·필수 확장·OCR 자원으로 구성한 서비스 자체의 압축 크기, 유휴 메모리, 준비 시간, 검색 응답을 잰다. 그 위에 웹 클라이언트와 네이티브 클라이언트를 각각 더해 전체 수치와 화면 증가분을 비교한다. PostgreSQL 공유 메모리를 프로세스마다 중복 합산하지 않는다. 정상 구동 수치가 나오면 설치 크기·시작 지연의 상한을 정한다.
- **사용 중 지연.** 확대·스크롤의 프레임 시간 p95, 작업 중 검색 지연, 두 번째 창 증가분, 대형 PDF에서 읽은 바이트와 최대 메모리, 닫은 뒤 남는 메모리, 방치 5분 동안 CPU를 기록한다. 60 Hz에서 프레임 시간 p95 33 ms 이하를 초기 기준으로 둔다. 한글 텍스트 순서·강조 좌표·색상과 SMB 단절 복구는 속도와 별도로 판정한다.

## 계획 검토 기록

2026-11-29 재검토에서 `f177dc7` 스냅샷의 DB 선언과 공용 작업 트리의 실행 경로를 확인했다. 기존 Free 컨테이너는 `healthy`였다. 읽기 전용 카탈로그 조회에서 PostgreSQL 17.12, `vector` 0.8.6, `pgcrypto` 1.3, `textsearch_ko` 1.0을 확인했다. Windows x64 호스트의 Node 26.4.0에서는 현 작업 트리에 설치된 `pg`, `sharp`, `@napi-rs/canvas`, `@huggingface/tokenizers`, `tesseract.js`의 import가 성공했다. Docker의 Node 22와 맞춘 서비스 시작, Windows·macOS용 PostgreSQL 패키지, 스키마 복원, 이관과 성능은 실행 검증이 남아 있다.

## Windows 서버 운영용 빌드

개발 PC에서 `npm run build:native -- <새 출력 폴더>`를 실행하면 웹 화면과 서버, 공용 패키지 런타임, 운영용 의존성 목록, 리비전 정보를 함께 준비한다. Windows 운영 PC에서 해당 폴더에 Node 22로 `npm install --omit=dev --no-fund --no-audit`를 실행한다. PostgreSQL 17과 pgvector는 별도의 Windows 프로세스로 실행한다.

| 환경 변수 | Windows 운영 시 값 |
| --- | --- |
| `BOOKS_ROOT` | 접근 권한을 확인한 NAS UNC 경로 |
| `PDFIT_ACCOUNT_DATA` | 운영 폴더의 계정 상태 디렉터리 |
| `PDFIT_GENERATED_ROOT` | 기존 설치에서 이전한 `.pdfit-data`의 로컬 사본 |
| `PDFIT_LEGACY_DATA_ROOT` | 기존 설치의 레거시 데이터 디렉터리 |
| `PGPORT` | PDFit 전용 PostgreSQL 루프백 포트 |
| `PDFIT_POSTGRES_ADMIN_PASSWORD_FILE` | 유지보수 계정만 읽을 수 있는 관리자 암호 파일 |
| `PDFIT_MAINTENANCE_PORT` | 계정 유지보수 프로세스의 루프백 포트 |
| `SERVER_PORT`, `PDFIT_LISTEN_HOST` | 프록시가 연결할 HTTP 포트와 수신 주소 |
| `UV_THREADPOOL_SIZE` | 서재 접근이 멈췄을 때 다른 파일 처리를 계속할 수 있도록 32 사용 |

HTTP와 유지보수 프로세스는 서로 다른 비관리자 Windows 계정으로 실행한다. 유지보수 TCP 요청은 기존 설치의 비밀로 만든 인증 토큰을 검증하고 루프백에서만 수신한다. 데이터베이스 관리자 암호는 HTTP 계정의 파일 접근 권한에서 제외한다. `runtime.json`을 포함한 기존 계정 설정은 그대로 옮긴다.

기존 설치를 옮길 때는 원본의 DB별 논리 백업, 역할 및 권한, 계정 파일, 생성 데이터, 공유 PDF를 확보한다. 서비스 쓰기가 멈춘 상태에서 마지막 백업을 만들고 새 호스트에서 복원한다. NAS 서재를 그대로 사용할 경우 로컬 생성 데이터와 NAS의 설치 식별자가 같아야 한다.

이관한 DB에서 유지보수 프로세스의 권한으로 `node dist/server/maintenance-main.js book-root-relocate <이전 서재 절대 경로>`를 실행한다. 이 명령은 기존 DB에 등록된 경로, 두 설치 식별자, 계정별 서재 및 생성 데이터 디렉터리, 보류 중인 파일 작업을 확인한 뒤 경로만 등록한다. 서비스 시작 순서는 PostgreSQL, 유지보수, HTTP다.
