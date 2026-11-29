# PDFit Windows·macOS 데스크톱 포팅 계획

2026-11-29 · PDFit Free 소스와 공개 자료 검토. 첫 설치 대상은 Windows 11 x64와 macOS Apple Silicon으로 잡는다. Windows ARM64와 Intel Mac은 PDF 엔진, 런타임, 설치 패키지를 각 아키텍처의 실제 기기에서 검증한 뒤 추가한다.

설치형 PDFit은 로컬 PDF를 바로 열고 같은 앱에서 폴더 라이브러리·태그·읽기 위치·주석·검색을 다룬다. 제품의 화면은 네이티브 창에 그리며 Docker, 브라우저, WebView, 별도 Node.js·DB 설치를 전제로 하지 않는다. AI 서버 연결은 선택 사항이다. 이 계획은 Free의 로컬·USB·SMB 사용을 대상으로 한다. Pro의 Google Drive·인증·결제와 여러 기기가 접속하는 서버 운영은 각각 기존 배포 경로가 담당한다. 데스크톱에서 LAN 브라우저 접속이 필요한 경우 별도 기능으로 검토한다.

**첫 비교는 Lynxtron과 Avalonia로 한다.** Lynxtron은 TypeScript를 가장 많이 살릴 후보다. Avalonia는 화면 접근성과 Windows·macOS 통합을 확인할 대조 후보다. 설치 파일과 메모리를 더 줄일 여지가 크면 Slint를 같은 조건에서 재본다. PDF 렌더러는 후보 모두에 같은 네이티브 PDFium을 붙인다. DB 기능 비교의 기준은 내장 PostgreSQL이다. PGlite로 DB 서버 프로세스를 없앨 수 있는지 먼저 시험한다. SQLite 전환은 검색·이관 비용까지 산정한 뒤 결정한다.

## 포팅에 걸리는 현재 코드

| 경계 | 소스에서 확인한 내용 | 데스크톱에서 할 일 |
| --- | --- | --- |
| 설치 | CLI가 `docker info`를 확인한다. 이식형 ZIP도 Linux Docker 이미지를 가져온다. [CLI](../bin/pdfit.mjs#L73) · [ZIP 생성](../scripts/release-stage.mjs#L453) | Free 소스에 네이티브 빌드·설치 경로 추가 |
| 서비스 수명 | Free 진입점이 PostgreSQL 연결, 설정·임베딩 초기화, Express 실행까지 맡는다. 공용 조립부는 감시기와 작업 스케줄러를 만든다. [Free 진입점](../apps/pdfit/src/server/index.ts#L47) · [서버 조립](../packages/pdfit/src/server/bootstrap/index.ts#L62) · [공용 라우터](../packages/pdfit/src/server/bootstrap/createCommonRouters.ts#L104) | 앱 시작·종료와 서버 생성 분리. 파일 감시, 작업 큐, DB 연결의 종료 순서 노출 |
| 저장·검색 | `MetadataStore` 경계가 있다. Free의 설정·임베딩 저장소에는 `pg`가 직접 들어간다. 본문 검색은 NFC 정규화 후 `pg_catalog.simple`을 쓴다. 임베딩은 pgvector HNSW와 PostgreSQL 작업 잠금을 쓴다. 이미지는 Linux용 `textsearch_ko`와 MeCab도 설치한다. [저장소 계약](../packages/pdfit/src/shared/index.ts#L71) · [설정](../apps/pdfit/src/server/services/settingsStore.ts#L64) · [검색 SQL](../packages/pdfit/src/server/postgres/contentSearch.ts#L108) · [임베딩 저장소](../packages/pdfit/src/server/embedding/store.ts#L37) · [이미지 구성](../apps/pdfit/docker/Dockerfile) | 설정·임베딩 저장 경계 추출. `textsearch_ko` 실제 호출과 이관 원본의 확장 의존성을 확인한 뒤 패키지 구성 결정 |
| 뷰어 | WebGPU 진입점과 PDF.js 대체 경로가 있다. 고정된 `@pdfgpu/core` 0.1.17의 래스터 공급자도 `ImageBitmap`·Canvas 등 브라우저 타입을 돌려준다. [WebGPU 경로](../packages/pdfit/src/front/components/PdfGpuViewer/index.tsx#L223) · [PDF.js 경로](../packages/pdfit/src/front/components/PdfViewer/index.tsx#L363) · [버전 고정](../packages/pdfit/vendor/pdfgpu-build.json) | PDF 렌더링·입력·오버레이를 네이티브로 구현. 페이지 배치, 좌표와 저장 계약은 테스트 자료로 재사용 |
| 파일 | `BOOKS_ROOT`와 책의 폴더·파일명이 메타데이터 연결에 쓰인다. 감시기는 `fs.watch`를 사용한다. 파일 이동은 Linux의 `mv`와 다른 OS의 하드링크 경로로 갈린다. [파일 감시](../packages/pdfit/src/server/services/watcher.ts#L111) · [파일 이동](../packages/pdfit/src/server/services/libraryFileOperation.worker.ts#L36) | Windows UNC·이동식 드라이브와 macOS 마운트를 OS 경로로 연결. 하드링크를 지원하지 않는 NAS·exFAT에서 파일 작업 검증 |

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

1. **창과 서비스.** 프레임워크별 UI에서 공용 [API DTO](../packages/pdfit/src/common/protocol/)와 작업 이벤트를 사용한다. 먼저 기존 Express 서비스의 내부 동작을 보존하고 자식 프로세스 또는 Lynxtron의 Node 호스트에서 돌린다. 두 번째 창도 같은 서비스와 DB를 사용한다. 백엔드 내부 API가 필요할 때는 `127.0.0.1`의 임시 포트와 실행마다 바뀌는 인증값을 자식과 공유한다. 로드된 웹 페이지가 API를 이용할 수 없도록 Host/Origin과 CORS를 제한하고 파일 핸들·선택된 경로만 렌더러에 넘긴다. IPC는 창, 대화상자, 앱 수명 관리 등 데스크톱 경계에 쓴다.
2. **PDF 엔진.** [PDFium](https://pdfium.googlesource.com/pdfium/)을 버전·해시·라이선스 고지와 함께 패키징한다. 비교 시제품은 페이지 텍스트·글자 영역, 목차, 회전·CropBox를 읽는다. 암호 입력도 지원하고 화면에 보이는 타일부터 작은 캐시로 그린다. 파서와 렌더링 작업은 UI 밖에서 다룬다. 알 수 없는 PDF 열기, 취소, 충돌 복구와 파서 업데이트를 검증한다. PDF 스크립트 실행 없는 빌드를 기준으로 삼는다. 공통 엔진의 macOS 구동에 문제가 있으면 macOS의 [PDFKit](https://developer.apple.com/documentation/pdfkit)으로 비교한다. [PDFium 빌드 목록](https://github.com/bblanchon/pdfium-binaries) · [Rust 바인딩](https://github.com/ajrcarey/pdfium-render)
3. **뷰어 동작.** 공용 테스트에서 쪽 번호 기준, 낱장·펼침 짝, 확대 기준점, 찾아가기, 선택 사각형과 주석 좌표를 고정한다. 네이티브 쪽에서는 타일 렌더링과 주석·클립 오버레이를 각각 합성한다. 스캔 PDF의 OCR 텍스트와 원래 텍스트 레이어도 같은 좌표 계약으로 다룬다. [쪽 짝 로직](../packages/pdfit/src/front/viewer/spreadPairing.ts) · [좌표 변환](../packages/pdfit/src/front/annotation/coordinates.ts) · [주석 저장](../packages/pdfit/docs/annotation-persistence.md)
4. **데이터와 라이브러리 경로.** DB·설정·클립을 Windows의 `%LOCALAPPDATA%\PDFit` 또는 macOS의 `~/Library/Application Support/PDFit` 아래에 저장한다. 책은 사용자가 선택한 경로에 둔다. 썸네일·색인과 사용자 원본을 구분한다. 기존 상대 책 ID는 유지하고 Docker의 절대 경로를 OS 경로로 재매핑한다. NFC/NFD와 대소문자 충돌, UNC와 `/Volumes`, 재연결 때 경로가 바뀐 USB·SMB를 검증한다. 파일 이동은 목적지 덮어쓰기 방지, 중간 실패 후 복구, 파일 시스템 간 이동을 테스트한다. SMB 감시가 실패하면 재스캔으로 갱신한다. 연결이 끊겨도 기존 카탈로그·썸네일은 읽힌다.
5. **로컬 런타임.** Windows와 macOS에서 Node 실행 파일과 워커 스크립트 및 OCR/WASM 파일을 확인한다. `sharp`·`@napi-rs/canvas`·토크나이저는 OS·아키텍처별 네이티브 바이너리를 검증한다. Lynxtron의 Node 런타임으로 실행하는 경우 Node-API 모듈과 `worker_threads`를 함께 재현한다. 양쪽 시제품의 비교에는 동일 노드 버전과 기능 세트를 사용하고 실제 프로세스·중복 런타임을 따로 기록한다. Free의 한 스케줄러와 워커 풀을 재사용한다. 앱을 종료하면 감시와 큐를 정리한다. 진행 중이던 작업은 다음 실행에서 재개한다.

### DB 선택과 기존 데이터 이관

| 선택지 | 일정과 조건 |
| --- | --- |
| **앱 전용 PostgreSQL 17 + pgvector** | SQL 차이를 줄이는 기준 구현. 앱이 사용자 데이터 폴더에 `initdb`하고 전용 포트·계정으로 관리한다. 시작·중지, 충돌, 버전 이행을 설치 생명주기에 포함한다. Windows pgvector는 공식 `nmake` 절차가 있다. macOS용 동적 라이브러리·서명과 `pgcrypto`, Windows의 `textsearch_ko` 빌드 또는 제외 가능성은 별도 확인한다. [pgvector 설치](https://github.com/pgvector/pgvector#installation) · [textsearch_ko 빌드](https://github.com/i0seph/textsearch_ko) |
| **PGlite + pgvector** | WASM PostgreSQL을 Node 워커 안에 넣는 경량 후보. `Pool`에 직접 의존하는 코드를 DB 계약 뒤로 옮긴다. 단일 연결에서 읽기·쓰기·배치 큐의 순서, `FOR UPDATE SKIP LOCKED` 사용처, `pgcrypto`와 HNSW 쿼리, 강제 종료 후 복구, 백업 호환을 확인한다. 읽기 지연과 작업 처리량이 기준을 넘으면 내장 PostgreSQL로 간다. [PGlite](https://pglite.dev/docs/about) · [확장](https://pglite.dev/extensions/) · [단일 연결](https://pglite.dev/docs/) |
| **SQLite + FTS5** | DB 서버를 없애는 대안이다. 실제 책 제목·초성·한글·OCR 쿼리에서 `unicode61`과 trigram을 비교한다. trigram의 3글자 미만 검색을 별도 경로로 처리하고 기존 결과·강조·순서와 대조한다. 벡터는 소규모 정확 검색에서 시작해 실측 후 인덱스를 고른다. `sqlite-vec`는 후보이며 HNSW·큐 동작을 대신한다고 전제하지 않는다. WAL DB는 로컬에 두고 읽기·쓰기·잠금·백업을 검증한다. 기존 `migrateSqliteMetadata`는 SQLite에서 PostgreSQL로 가져오는 함수다. [FTS5](https://www.sqlite.org/fts5.html) · [WAL](https://sqlite.org/wal.html) · [sqlite-vec](https://github.com/asg017/sqlite-vec) · [기존 이관 함수](../packages/pdfit/src/server/postgres/index.ts#L1051) |

- PostgreSQL끼리는 `pg_dump`/복원을 사용한다. 원본의 확장·버전과 백업/복원 순서를 먼저 기록한다. 다른 DB로 옮길 때는 버전 있는 논리 내보내기로 책 ID, 태그·태그 폴더, 읽기 위치·뷰어 설정, 주석·클립, 책 코멘트·목차·OCR 수정, Book Bot 기록을 이관한다. AI 인증정보는 내보내기에서 제외한다. 새 환경에서 자격 증명을 다시 입력한다. [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)
- 대상 DB와 클립 파일을 임시 위치에 복원하고 레코드 수, 참조 관계, 첨부 해시, 실제 책 열기를 대조한다. 메타데이터와 사용자 파일이 맞으면 라이브러리를 바꾼다. 썸네일과 재생성 가능한 검색 색인은 후속 작업으로 다시 만든다. 이관을 재실행해 중복 여부를 확인한다. 이관 실패 시 기존 실행 환경으로 복귀하는 절차도 검증한다.

## 구현 순서와 통과 조건

| 순서 | 산출물 | 통과 조건 |
| --- | --- | --- |
| 1. 기준선과 시제품 | 기존 Docker+브라우저 수치. 같은 PDFium·문서·동작을 갖춘 Lynxtron/Avalonia 실행 파일. 비교 범위는 2주를 상한으로 제안 | Windows·macOS에서 한글 이름의 PDF 열기, 확대·휠·트랙패드, 가상화 목록, 한글 IME, 창 두 개, 텍스트 선택·주석 하나, NVDA/VoiceOver로 목록과 도구막대 탐색. 배포형 패키지에서 브라우저 모듈 검사. 필수 동작이나 자원 목표를 놓치면 Slint와 같은 시제품을 비교하고 원인을 남긴다. |
| 2. Free 호스트 이식 | 실행 진입점, 호스트 경로·프로세스 관리, 초기 DB와 이관 도구 | 새 Windows·macOS 계정에서 Docker와 전역 Node·DB 없이 설치. 설정 저장, 감시·스케줄러 재시작, USB·SMB 오프라인·복구, 읽기 위치·주석 데이터 이관을 양쪽에서 통과 |
| 3. 설치형 베타 | 파일 연결, 라이브러리·태그, 뷰어와 주석, 키워드 검색, OCR, 데이터 백업·복원 | 텍스트·스캔·혼합·암호·손상 PDF, 여러 창의 상태 동기화, 대용량 문서 줌·탐색, 스크린리더·한글 IME, GPU 없는 환경에서 UI 유지. 의미 검색·Book Bot은 별도 검증을 거쳐 기능 동등성 목록에 기록 |
| 4. 공개 배포 | Windows 서명 설치 파일, macOS 서명·공증 DMG | 공식 대상 OS의 깨끗한 실제 기기에서 설치·업데이트·중단 복구·제거·재설치. 제거 시 데이터 보존. 서명·해시·의존성 목록을 설치 파일마다 검증 |

Windows는 사용자 권한의 서명된 `.exe` 설치 프로그램부터 검토하고 MSIX는 파일 연결과 자식 프로세스 제약을 검증한 뒤 결정한다. macOS는 `.app`을 `.dmg`로 배포하고 내부 실행 파일과 라이브러리를 서명한 뒤 공증 및 stapling을 한다. 실행 파일 업데이트와 DB 마이그레이션을 따로 기록한다. 이전 앱으로 돌아갈 때는 호환 DB 또는 백업을 선택한다. [Microsoft 서명 문서](https://learn.microsoft.com/en-us/windows/msix/package/signing-package-overview) · [Apple 공증 문서](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/)

### 경량 여부를 재는 방법

- **동일 부하.** Windows x64와 Apple Silicon 실기에서 각각 같은 한글 텍스트 PDF, 1,000쪽 스캔 PDF, 1 GB급 PDF와 10,000권 목록을 쓴다. 첫 설치 후 실행과 재실행은 별도로 측정한다. 후보별 릴리스 빌드에서 시작·열기는 20회 반복하고 p50/p95를 남긴다. Docker+브라우저 기준선은 Docker VM까지 포함한 수치와 앱 프로세스 수치를 구분해서 기록한다.
- **초기 목표.** 압축 설치 파일 100 MiB 이하와 전체 프로세스 메모리 200 MiB 이하(유휴 60초)를 제안한다. p95 기준으로 첫 창은 1.5초 이내, 로컬 일반 PDF의 첫 페이지는 2초 이내가 목표다. PDFium·Node·DB·작업 프로세스를 모두 센다. 용량·메모리 목표는 시제품 채택 판단에 쓰며 운영 실측값은 아니다. 선택 설치 OCR 모델은 다운로드 및 설치 크기를 따로 밝힌다. 기본 오프라인 기능에 들어가는 OCR 자원은 기본 크기에 포함한다.
- **사용 중 지연.** 확대·스크롤의 프레임 시간 p95, 작업 중 검색 지연, 두 번째 창 증가분, 대형 PDF에서 읽은 바이트와 최대 메모리, 닫은 뒤 남는 메모리, 방치 5분 동안 CPU를 기록한다. 60 Hz에서 프레임 시간 p95 33 ms 이하를 초기 기준으로 둔다. 한글 텍스트 순서·강조 좌표·색상과 SMB 단절 복구는 속도와 별도로 판정한다.

## 계획 검토 기록

2026-11-29 기준 소스·공식 발표·릴리스 파일의 정적 검토다. PDFit 기준 소스 HEAD는 `5ed107f`였다. 공용 작업 트리에는 별도 변경이 진행 중이었다. 기존 Free Compose 서비스는 `docker compose --profile standalone ps --format json pdfit`에서 `healthy`였다. 문서 그래프 검사와 로컬 링크·문체 검사를 통과했다. 새 설치 실행, 프레임워크 시제품, CEF 미포함 패키지, 네이티브 모듈 로딩, 데이터 이관과 성능 수치는 구현 단계에서 검증한다.
