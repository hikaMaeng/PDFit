# Internals

## Recent book registrations

[The local catalog](../src/server/postgres/index.ts#syncBooks) records when each
PDF first enters the index. File refresh, single-PDF rename, and move preserve
the timestamp. The schema migration initializes existing records with the last
saved file modification time where available. Entries without a known time
appear once a scan indexes the PDF.

## Book clip counts

The [PostgreSQL migration](../src/server/postgres/bookClipCounts.ts#bookClipCountsSchema)
backfills `books.clip_count` once. Clip inserts and deletes change it in the
same transaction as the clip. A book indexed later starts with the count of
its saved clips. Book lists read the count directly from `books`.

[BookClipButton](../src/front/components/clips/BookClipButton.tsx#BookClipButton)
selects one of eleven complete graphics from the list record. Confirmed
mutations broadcast the count and revision to other open library windows.
The newer revision wins when messages arrive out of order.

The PostgreSQL store keeps schema ownership for:

* `reading_progress`
* `tags`
* `book_tags`
* `viewer_state`

The watcher reconciles missing files against tracked metadata and emits SSE notifications for front refreshes.

## WebGPU viewer contract

`@pdfgpu/core` is the performance path: PDFium produces a low-resolution preview
and visible detail tiles, its byte-budget cache bounds raster memory, and its
renderer composites the visible frame with WebGPU. The PDFit adapter displays
an error when the browser cannot provide a WebGPU device.
`front/components/PdfGpuViewer/index.tsx` is the PDFit React adapter;
the controller remains the mutable source of truth outside React.

The viewer requires a secure browser context. An HTTPS page can expose
`navigator.gpu` even if the browser cannot acquire a GPU adapter. In Chrome,
check **Use graphics acceleration when available** in the browser's System
settings. If the setting is already on, see the
[Chrome WebGPU troubleshooting guide](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips).

The [PDFit adapter](../src/front/components/PdfGpuViewer/index.tsx) requests four
PDFium workers. Core uses two for previews and two for detail, with one render in
flight per worker. A visible preview is read from cache or requested immediately.
Detail work starts after 200 ms of viewport stability. After 500 ms, preview
prefetch resumes in both directions from the current page and skips cached
pages. The 64 MiB preview budget favors nearby pages and the separate 128 MiB
detail budget protects visible tiles.

The toolbar calls `setDeskew` on the active controller. While Deskew is on, PDFGPU asks its preview workers to measure angles for pages that still need a measurement. The controller uses the same angle for detail tiles, capture, [annotation projection](../src/front/annotation/coordinates.ts), and the [bookmark overlay](../src/front/components/PdfGpuViewer/BookmarkOverlayLayer.tsx). Annotation and bookmark coordinates stay in source PDF points.

PDFit does not own a second pdfgpu implementation. Core interaction transitions,
DPI normalization, layout, queueing, and rendering are tested and versioned in
the independent repository. PDFit retains app-specific session state and viewer controls.

During initial loading the core snapshot exposes `loadPhase`, `loadProgress`,
`loadProgressDeterminate`, `loadedPages`, and `loadPageCount`. The percentage covers document download, document opening, plus
the preview pages needed for the initial viewport; later pages remain lazy and
are not falsely reported as pre-rendered.

The controller snapshot is deliberately immutable-by-reference per emission so
`useSyncExternalStore` can detect each update without copying domain state into
React.

The controller publishes viewport geometry separately from its state snapshot.
[ViewerLayers](../src/front/components/PdfGpuViewer/ViewerLayers.tsx) reads the
controller's visible page indices and keeps overlays attached to those pages
during pan, scroll, and resize. Reading-position persistence also subscribes to
viewport geometry. A status change only updates consumers of the affected fields.

## Viewer zoom contract

The zoom value stored in `viewer_state.scale` and shown in the viewer toolbar is a
physical PDF zoom ratio. At 100%, one PDF inch (72 points) occupies 96 CSS pixels.
Fit-width and fit-height
convert available CSS pixels back into this user-facing zoom ratio, while bookmark and
annotation data remain in unscaled PDF-point coordinates.
Documents without persisted viewer state start at 100%. Existing per-document
zoom values are restored unchanged.
Fit buttons replace a manually entered zoom, including values above 100%.
In two-page layout, height fit is bounded by the available spread width so
both pages remain in the viewport. The PDF.js renderer calculates the minimum
of height fit and spread-width fit; PDFGPU uses its `page` fit and persists that
user action as `height` for the two-page layout. The displayed percentage is
the resulting PDF zoom, not a fixed 100% label.

[PDF.js fit layout](../src/front/components/PdfViewer/index.tsx) reserves the
vertical scrollbar gutter in continuous scroll and the horizontal scrollbar
gutter during continuous height fit. The fit effect observes the viewport's
border box and uses the same reference page size throughout a document load.
Raster updates and background page loads do not recalculate zoom.
[PDFGPU](../src/front/components/PdfGpuViewer/index.tsx) reserves the vertical
gutter and keeps its padding constant across fit modes.

## Canvas movement

[PositionedCanvas](../src/front/components/PdfGpuViewer/CanvasMoveSurface.tsx#PositionedCanvas)
moves the PDFGPU viewport, text layer, annotations, clips and page-edit controls as one.
The drag overlay and toolbar sit outside that layer. PDFGPU keeps its viewport size
and page coordinates. For a page wider than the viewport,
[useCanvasMove](../src/front/components/PdfGpuViewer/useCanvasMove.ts#useCanvasMove)
scrolls the requested edge into the composited area before aligning it with the frame.
The offset lives in the open viewer. Reset removes it and restores any horizontal
scroll position changed by edge alignment.

## Reused viewer window contract

`front/viewer/openViewer.ts` assigns a deterministic named browsing context from the
encoded `(folder, filename)` key. An already registered viewer receives a same-origin
`pdfit-viewer-command`, focuses itself, and acknowledges the command; the sender falls back
to navigating a newly created blank target only when that registry record was stale. The
viewer records the requested page in `front/model/viewerNavigationModel.ts`. `PdfGpuViewer`
applies that value only at `loadPhase === 'ready'`, so a command delivered during loading is
not lost. `PdfListItem` is the sole file-row launcher for both folder and tag pages.

## Cross-window bookmark change contract

## Cross-window message router

`front/model/windowSync.ts` owns the single browser transport. It sends a `{ id, topic, payload }`
envelope through `BroadcastChannel` with `localStorage` fallback, de-duplicates IDs per window,
and routes a matching topic only to its registered lambda. A new sync feature adds a stable topic,
serializable payload, payload guard, and a scoped subscriber; it does not add another window event,
channel, or storage listener.

## Cross-window bookmark change contract

`front/model/bookmarkEvents.ts` is the typed bookmark adapter over the message router. Its
`bookmark.change` payload is `(folder, filename, kind)`. Subscribers validate it: the service
gallery reloads its global list and count, while each viewer reloads only when the target book
matches its route. Every completed create, edit (comment and colors included), or deletion uses
this route from either window. The event intentionally carries no bookmark payload: the PostgreSQL
API remains the shared source of truth.

## Bookmark overlays

`front/model/bookmarkModel.ts` holds the persistent clip list. Both engines place the
[collapsible palette](../src/front/components/PdfGpuViewer/AnnotationControls.tsx#AnnotationControls)
and [clip list](../src/front/components/PdfGpuViewer/BookmarkPanel.tsx#BookmarkPanel)
over the full-width viewer as siblings of its capture surface. The palette's
[drag hook](../src/front/components/PdfGpuViewer/useDraggablePalette.ts#useDraggablePalette)
saves its position. The clip list uses the
[popup geometry hook](../src/front/hooks/useViewerPopupGeometry.ts#useViewerPopupGeometry)
to save its position and size per book. Until the first move or resize, it uses
the previous clip list position and sizes the list to the number of clips.
The [tool model](../src/front/viewer/toolModel.ts#ViewerToolModel) uses the
active tool to determine whether to show the clip list. **Clips** opens the
list and enables capture and editing. Capturing a region and navigating from
a card keep the tool active. Press **Clips** again, close the list or choose
another tool to stop editing. The card footer and page overlay share
[clip actions](../src/front/components/PdfGpuViewer/BookmarkActions.tsx#BookmarkActions).
Outside clip mode the rectangles ignore pointer events. The
[comment layer](../src/front/components/PdfGpuViewer/ClipCommentLayer.tsx#ClipCommentLayer)
observes hover and click in reading mode so readers can still select
text and drag the page.
The [region](../src/front/components/PdfGpuViewer/BookmarkRegion.tsx#BookmarkRegion)
previews a move or corner drag in screen pixels. On release, PDFGPU recaptures
the selection in PDF points. The overlay uses the page transform for zoom and
scroll. Each card keeps its list position during edits.
The React overlay is a sibling of the PDFGPU-owned viewport because the core
controller owns and replaces the viewport's child DOM.

Bookmark assets are served from the current sibling `books/bookmarks` directory
with the historical `data/bookmarks` directory as a read-only fallback. New
captures are stored only at the current location.

## Hosted IndexedDB cache

The optional browser cache owns `meta`, `folders`, `pdfs`, `tags`, `pdfTags`,
`bookmarks`, `progress`, `viewerStates`, and `syncState`. A schema-versioned hydration
marker makes subsequent service loads read locally. Cache replacement uses one read-write
transaction so the UI never observes a partially hydrated snapshot.

[IndexedDB lookup and reconciliation](../src/front/cache/metadataCache.ts) upgrades
the database in place. Folder reads use the folder-name and parent-folder indexes.
Tag reads fetch relations by PDF ID and load each referenced tag once. Background
revalidation writes changed rows in one transaction and returns the folder names
whose files or tags changed. The rail uses this result to target invalidation.

PDF list projections retain each row's `driveFileId`. Folder navigation places that ID
in the viewer URL, and the viewer chooses `/api/folders/by-id/:driveFileId` for PDF bytes.
The folder/name URL remains a compatibility fallback only when no ID is available. The
hosted adapter can therefore serve repeated PDF Range reads without rebuilding a Drive
snapshot or searching by mutable names.

## Direct resumable upload

The hosted client first validates the `%PDF-` signature, requests a metadata-only remote
session, and uploads sequential 8 MiB chunks from `File` slices. A network interruption
causes an empty status PUT; the next offset always comes from the remote `Range` response.
One expired session may be recreated. Multiple selected files share aggregate progress and
the IndexedDB snapshot is invalidated only after every completed file has been verified by
the service. Local adapters continue using the multipart endpoint.

## Hosted incremental refresh

The common browser refresh contract remains `POST /api/folders/refresh`; hosted storage
implements it with a Spreadsheet `changePageToken`. After the server applies all Drive
change pages, the browser invalidates and atomically rehydrates IndexedDB. Local filesystem
refresh behavior is unchanged.

## Hosted metadata outbox

Hosted tag, bookmark, progress, and viewer-state mutations are written to the separate
`pdfit-metadata-outbox-{account}` IndexedDB before their HTTP request begins. A successful
response removes the exact operation; a terminal 4xx response also removes it and restores
the authoritative cache. Network and 5xx failures remain durable for startup/online retry.
Coalescing keys retain only the latest progress, viewer state, tag relation, color, or edit
intent. Bookmark creation instead retains its UUID operation ID so a repeated request maps
to the same service-side bookmark and Drive image identities.

The outbox is a narrow partial-failure bridge, not a general reconciliation engine. It does
not scan Drive for orphan images or delete remotely unreferenced data.

## Document list open history

The list shares a responsive grid with `PdfListHeader` for name, last-opened time,
and tag columns. List and cover tags navigate to the same `/tag/:name` route as
the LNB; relation deletion remains in the tag-management dialog.
The five-column layout applies at 900 CSS pixels and wider, or on coarse-pointer
tablets at 720 pixels and wider. A narrow mouse/desktop window keeps its former
compact layout; folder and tag lists use the same rule for headings and rows.

`documentOpenHistory` records the browser timestamp when the viewer mounts or
receives a same-document open command. Records use a Drive file ID when known,
otherwise folder plus filename, and a localStorage key separated by the metadata
cache account scope. Standalone local mode uses the `local` scope. A storage event
updates the list in another window. This history is local to the browser and is
not substituted with the PDF's modified time or synchronized to the server.
Missing or invalid history displays a dash; unavailable storage does not block
the viewer. Compact tag chips fit within their column on narrow screens.
On coarse-pointer tablets at 720 CSS pixels and wider, the opened timestamp has
separate non-wrapping date and time lines in both folder and tag lists. Desktop
retains its single-line timestamp. The tablet library header stays accessible
while scrolling so its menu button can reopen the folder/tag drawer.
Cover-card links target the PDFit `/viewer/` route, including long-press and
new-tab navigation in Safari. The raw `/api/folders/by-id/` URL is only for
PDF bytes and thumbnails; opening that URL directly uses the browser's native
PDF display and cannot show PDFit navigation or annotation controls.
The viewer root prefers dynamic viewport height where supported, while both
viewer toolbars retain a foreground stacking layer and horizontal overflow to
keep page-mode controls accessible during touch scrolling.
Both the PDF.js and PDFGPU viewer workspaces use a light blue-gray canvas
(`#e8decd`) in light mode and retain the original `#3a3a3a` in dark mode.
The PDF.js page shadow is softer on the light canvas; bookmark sidebars and
their text follow the same appearance preference. The PDF page pixels are not
recolored by the site theme (the separate invert control is unchanged).
`pdfit.color-mode` is stored per origin. An already-open viewer listens for
browser `storage` events so changing the library theme in another window also
updates the viewer header, toolbar, annotation rail, and workspace immediately.

## Remote PDF loading

The legacy viewer first asks the authenticated by-ID endpoint for the current
PDF size with `HEAD`. For files up to 20 MiB it downloads the body once and
passes those bytes to PDF.js, reporting stream progress while they arrive. This
avoids several high-latency Google Drive byte-range requests for ordinary
documents. Larger files and other PDF URLs continue to use 2 MiB PDF.js range
requests with automatic fetching and the competing full-body stream disabled.
The HEAD endpoint checks file ownership exactly as the GET endpoint does and
does not expose a content stream. Viewer cleanup aborts an unfinished download.

The local folder/file route also gets a HEAD probe before PDF.js starts. The
[initial-open retry](../src/front/viewer/pdfOpenRetry.ts#openPdfWithRetry) handles
connection failures and 502, 503 or 504 through the library guard's cooldown.
The viewer offers a manual retry after five automatic attempts. A missing file
still triggers the existing library refresh and missing-document message.

## Sidebar preferences and document selection

왼쪽 폴더·태그 항목은 이름과 개수만 표시한다. 섹션 제목 아이콘, 항목 이동,
드래그 대상 및 태그 선택 색상은 유지한다. 태그 색상 변경은 태그 페이지 제목과
태그 관리창에서 제공한다.

상단 `lnb-preferences` 버튼(지구본 아이콘, 접근성 이름은 언어)은 언어와 다크/라이트 선택 모달을 연다. 설정 페이지로 가는 톱니바퀴는 오른쪽의 별도 버튼이다.
기존 언어 모델과 테마 모델을 사용하여 즉시 반영하고 localStorage에 저장한다.
모달 닫기는 별도 저장이나 취소 동작이 아니다. 언어 확장이 없는 런타임에서는
언어 선택 항목을 표시하지 않는다.

언어 목록은 OBDILCI V6(2025-07)의 모국어·제2언어 인터넷 이용자 추정 비율 상위
10개 언어 순서(중국어, 영어, 스페인어, 아랍어, 힌디어, 러시아어, 프랑스어,
포르투갈어, 말레이어 계열, 벵골어)에 한국어와 기존 일본어를 추가한다.
원자료: https://www.obdilci.org/wp-content/uploads/2025/07/ResultsV6.xlsx
`PDFIT_LANGUAGES` 순서와 `PDFIT_LANGUAGE_LABELS` 자국어 표기를 공통으로 사용한다.
`pdfit.language` 저장값은 로그인·서재·뷰어에서 공유한다. 기존 8개 언어의
공통 메시지 표를 유지하고, 일본어/신규 3개 언어의 정적 번역 및 과거 하드코딩
문구 번역은 `front/i18n/catalog/`에 포함한다. 서비스의 구조화된 화면 문구도
동일한 카탈로그로 변환한다. 번역 대상은 제품 UI이고 파일명, 태그, 메모 등
사용자 데이터의 원문 식별자는 변경하지 않는다. 정적 카탈로그는 외부 번역
서비스 없이 사용되며, 신규 문구 추가 시 모든 언어와 변수 자리표시자를 검증한다.

[폴더 목록](../src/front/pages/FolderPage.tsx#FolderPage)과 [태그 목록](../src/front/pages/TagPage.tsx#TagPage)은 Drive 파일 ID를 유지해 책별 작업 대상을 구분한다. 같은 식별자가 반복되면 React 행 키에 발생 순서를 붙인다.

태그 관리창의 새 태그 색상 선택기는 `TagColorPicker`의 `swatch` 형태를 사용한다.
클릭 전부터 선택 색상을 원으로 보여주고 팔레트에서 선택한 색상을 즉시 반영한다.
팔레트는 기존 10색을 유지하면서 총 25색으로 확장한다.
태그 페이지 제목의 기존 태그 아이콘 형태는 유지한다.

## AI 자동 태그 안내 상태

폴더 도구 모음 버튼명은 `AI 자동 태그`이다. 무료 계정에서는 클릭 시
`AI 자동 태그 체험판을 소진하였습니다`로 바뀌고 회색 비활성 상태가 된다.
이는 페이지 내 안내 상태이며 서버 체험 할당량이나 결제 상태를 변경하지 않는다.
무료 안내 클릭에서는 실행 확인창·AI 요청을 호출하지 않는다. 유료 계정은 기존
태그 없는 문서 대상 확인·실행·진행·취소 흐름을 유지한다. 개별 문서 AI 버튼과
태그 관리창의 무료 제한은 유지한다.

왼쪽 폴더·태그 섹션 아이콘은 기본 파란색이며 펼침 화살표는 기존 색상을 유지한다.
왼쪽 탐색 순서는 `태그 → 폴더 → 북마크`이고 키보드 탐색 순서도 동일하다.
LNB의 태그·폴더·클립은 아이콘 옆에 이름을 표시한다. 클립 화면 상단 제목은 마이클립이며 태그 전체 초기화 버튼은 표시하지 않는다.
폴더·태그 제목의 아이콘·이름 간격은 모두 8px이다. 태그 제목의 색상 선택
버튼은 내부 패딩 없이 32px 아이콘을 사용해 폴더 아이콘과 같은 실제 간격을
유지한다. 두 화면의 문서 개수는 파란색 4px 모서리 사각 배지로 통일한다.

폴더 상단 제목 행 오른쪽에는 `업로드 → 새로고침 → 폴더 내 모든 태그 해제`
순서의 레이블 버튼을 둔다. 기존 파일 선택 입력, 새로고침 처리, 태그 해제 확인창을
연결하며 이전 목록 도구 모음에는 중복 표시하지 않는다. 좁은 화면에서는 원래
버튼 순서를 유지하면서 줄바꿈한다.

문서 목록 태그 열에는 태그 칩, 태그 관리, 개별 자동 태그 순으로 배치한다.
자동 태그는 기존 접근 권한을 유지하며 문서 정보·이동·삭제는 별도 작업 열에 둔다.

## 태그 작업 잠금 단위

책 목록 화면(`FolderPage`·`TagPage`·`useBookLibraryActions`)의 태그 작업 잠금은
`useTagMutationLocks`가 책 단위로 들고 있다. 잠그는 이유는 같은 책에 두 작업이
겹치면 낙관적 갱신이 엉키기 때문이므로, 한 책의 AI 자동 태그가 다른 책의 AI
버튼이나 태그 추가·삭제를 막지 않는다. 한 권 분류에 수십 초에서 수 분이 걸리는
만큼 화면 전체를 잠그면 그동안 아무 것도 못 한다.

- 책 단위: `ai:<키>`와 `tag:<키>`. 같은 책에 둘은 동시에 돌지 않는다.
  키는 `driveFileId ?? 파일명`이다.
- AI 동시 실행은 `AUTO_TAG_CONCURRENCY`(4)개까지다. 상한에 차면 그때 비로소
  진행 중이 아닌 책의 AI 버튼이 잠긴다. AI 처리 사용량이 한꺼번에 빠져나가지
  않게 하는 선이다.
- 폴더 전체 태그를 비우는 동안 문서별 태그 편집을 잠근다.
  `FolderPage`의 `folderMutation`이 그 토큰이고, 반대로 책 단위 작업이 하나라도
  돌고 있으면(`locks.anyBusy`) 폴더 태그 비우기를 시작하지 않는다.
- 태그 다이얼로그 안의 잠금은 그 다이얼로그가 연 책 하나만 따른다(`dialogBusy`).

자동 태그가 끝나면 목록을 다시 불러오지 않고 서버가 돌려준 `addedTags`·
`removedTags`만 반영한다. 전체 재조회는 같은 화면에서 동시에 돌고 있는 다른
책의 낙관적 갱신까지 서버 응답으로 덮어쓴다.
검색은 처음에 버튼만 보이고 클릭하면 포커스된 입력창을 연다. 닫기·Escape는
입력창을 접고 검색어를 초기화하여 전체 문서 목록을 다시 표시한다.

목록 행의 파일 작업과 표지 카드의 파일 작업 메뉴는 각각 해당 책의 이동·삭제를 연다.

폴더·태그 목록은 `LibraryFixedControls`로 보기 전환 도구 모음과 열 제목을 함께
고정한다. 제목 행은 스크롤되며 도구 모음은 main 스크롤 영역의 상단에 붙는다.
불투명 테마 배경으로 지나가는 문서와 겹쳐 보이지 않으며 좁은 화면의 줄바꿈에도
고정 영역 높이가 자동 반영된다. 앱 외곽은 화면 높이로 제한하고 왼쪽 메뉴는
문서 목록과 독립된 스크롤 영역을 유지한다.
라이트 모드의 폴더·태그 목록은 제목 줄과 바깥 여백까지 흰색 배경을 사용하며,
고정 도구 모음과 열 제목도 흰색 문서 행과 같은 표면색을 사용한다.
다크 모드는 기존 기본 배경색을 유지한다.

기본 `PDFit Library` 폴더는 서버에서 삭제를 금지하므로 왼쪽 메뉴에
휴지통을 표시하지 않는다. 이름 변경은 Drive 폴더 ID를 유지한 채 기본·일반
폴더 모두 허용하며, 서버 응답을 받은 뒤 캐시와 현재 폴더 경로를 갱신한다.
일반 폴더의 삭제 버튼은 활성 상태로 유지한다.
문서 목록의 파일명은 LNB 태그명과 같은 테마 글꼴, 일반 굵기 400 및
`body2` 자간을 사용한다. 목록의 글자 크기는 읽기 편한 기존 크기로 유지한다.
라이트·다크 모드 모두 동일한 글꼴 설정을 사용한다.

문서 정보 기본 탭에서는 사용되지 않는 `언어` 입력칸을 표시하지 않는다.
개인 문서의 기본 입력은 제목·부제·키워드로 단순화하며 작성자·작성 기관·작성일은
표시하지 않는다. 도서 정보 모드에서는 저자·역자·출판사·출간일·ISBN을 유지한다.
일반 문서의 정보 창 높이는 축소하고 도서 정보가 검색된 경우에만 기존 높이를 사용한다.
기존 메타데이터의 숨겨진 필드 값은 저장 호환성을 위해 그대로 보존한다.
공개 도서 정보 검색이 일치한 결과만 `documentType: book`으로 저장한다.
일반 문서에는 도서 전용 입력칸이나 수동 도서 전환 버튼을 표시하지 않는다.
다시 열 때 이 명시적인 구분을 우선 사용하고, 이전 버전에서 저장한 정보에만
ISBN·역자·목차·표지·출처 또는 도서 검색 출처를 통한 기존 추정을 적용한다.
PDF 파일 자체의 내용만 보고 도서 여부를 자동 판별하지는 않는다.

## Viewer mode transitions

PDF.js 뷰어에서 두 페이지 보기와 연속 스크롤을 전환하면 PDF 문서는 다시
다운로드하지 않는다. 그러나 각 레이아웃이 페이지 컴포넌트를 다시 만들므로
보이던 캔버스가 잠시 비어 보일 수 있다. 최근 완료된 페이지 렌더 6개를
PDF 페이지 객체와 캔버스 픽셀 크기로 제한해 재사용하고, 전환 직후 현재
페이지(두 페이지 보기에서는 양쪽 페이지)는 즉시 표시한다. 크기가 달라진
페이지나 캐시 밖 페이지는 기존 방식으로 렌더링한다.

파일 크기는 태그 오른쪽 열에 배치하고 이름·열린시간·태그와 같은 헤더를 제공한다.
데스크톱의 열린시간·태그·파일 크기는 같은 비율의 열 폭을 사용한다.
세 열 사이 간격은 모두 8px이며 이름 열은 2.75배 비율로 남은 공간을 사용한다.
네 열의 헤더와 열린시간·파일 크기 값은 각 열의 가운데에 정렬한다. 파일명은
읽기 편하도록 왼쪽 정렬한다. 문서 정보는 파일명 바로 옆에 24px 아이콘
전용 버튼으로 표시하고, 배경·테두리 없이 주 색상으로 파일명과 구분한다.
툴팁과 접근성 레이블에는 번역된 `문서 정보`를 유지한다.
모바일은 긴 파일명과 아이콘을 줄바꿈하여 겹침을 방지한다. 폴더·태그 화면 모두 기존
메타데이터 창을 열며 사용 설정과 유료 도서 정보 조회 권한을 유지한다. 문서 정보
창은 클릭 즉시 파일명 기반 입력 폼을 보여주며, 저장된 정보 조회 중에도 입력할 수 있다.
조회 응답이 늦게 와도 그 사이 사용자가 수정한 필드는 덮어쓰지 않는다. 저장과 정보 찾기는
초기 조회가 끝난 후 활성화한다. 같은 문서의 부모 화면이 재렌더링되어도 조회를 다시 시작하지 않는다.
일반 문서 안내 배너와 수동 도서 전환 버튼은 표시하지 않는다. 정보 찾기의 공개 데이터
제공처는 기존 도서 검색을 유지한다.
태그 목록의 파일명 아래 폴더 위치 배지는 표시하지 않는다. 실제 폴더와
이동 기능은 유지한다. 모바일은 파일 크기를 별도 행으로 배치한다.
태그 열은 데스크톱에서 `태그 값(100px) | 작업(92px)` 2칸 그리드를 열 중앙에
배치한다. 두 영역 내부도 가운데 정렬하여 태그 칩과 태그관리 사이 공백을
줄이면서 태그가 없는 행의 작업 위치를 유지한다.
목록·표지·뷰어의 작은 태그 칩은 글자 12px, 높이 22px를 사용한다.
태그관리 버튼은 파란색 밑줄 텍스트이고 AI 버튼과 나란히 둔다. 태그가
없거나 태그 이름 길이가 달라도 작업 버튼 시작 위치가 변하지 않는다.
체크박스 열은 24px(모바일 20px), 열 간격은 8px로
헤더·행을 같이 정렬한다. 태그 해제 한국어 확인 문구에서는 PDF 대신 문서를
사용한다. 폴더 삭제 확인과 문서 다운로드 안내도 한국어에서는 `문서`를
사용한다. 다운로드 확인창의 파일명 앞 PDF 아이콘은 표시하지 않는다.
태그 수는 기존 태그 연결 건수이고 실제 해제 동작은 바꾸지 않는다.

## 문서 목록 정렬과 라이트 팔레트

라이트 모드는 사용자가 선택한 D안의 맑은 하늘색 캔버스 `#e5f3ff`, 흰 표면과
문서 행 `#ffffff`, 베이지 사이드바 `#fff1d9`를 사용한다. 본문 글자와 구분선은
푸른 계열로 맞춘다. 본문 버튼·링크의 파란색은 밝은 바탕에서 읽기 쉬운
`#22699c`를 사용하고, 사이드바의 파란색 아이콘·선택 표시는 진한 배경에서
구분되도록 더 밝은 `#63b8ee`를 사용한다. 다크 모드와 태그별 고유 색상은
변경하지 않는다.


### LNB·검색·목록 헤더 표시 (2026-10-02)

문서 목록의 이름·열린시간·태그·파일 크기 헤더는 왼쪽 정렬한다. 폴더 문서 수는 보기 전환 도구 모음에 표시하고 검색은 폴더 제목 옆에 둔다. 업로드·새로고침·태그 해제 버튼 간격은 12px이다. 검색창에는 결과 수를 표시하지 않으며 빈 결과는 파일 검색 아이콘과 “일치하는 파일이 없습니다.”, “검색어 지우기”로 안내한다. 라이트 모드 뷰어 캔버스는 `#e8decd`, 도구·클립 영역은 `#f5efe4`를 사용한다.


### 문서 정보·열린 날짜·라이트 모드 표시 (2026-10-02)

목록과 표지보기의 헤더 순서는 이름 → 태그 → 문서정보 → 시간 → 파일 크기다. 문서정보 작업은 아이콘 대신 밑줄 있는 글자로 표시한다. 표지 카드는 수정일 대신 계정별 열린 날짜를 표시한다. 한국어 날짜는 올해 `10월 1일`, 다른 연도 `2025년 9월 30일`이며 시·분은 생략한다. 열람 기록이 없으면 `—`를 표시한다. LNB는 파스텔 베이지 `#fff1d9`, 선택 배경은 `#f5dfb9`이며 클립 아이콘은 AttachFile이다. 마이클립 본문은 라이트 모드 문서 목록과 같은 흰색이다. 계정 하단 이름·이메일·만료일은 각각 `#403a30`, `#6f6556`, `#2e6744`로 표시한다.


표지보기에는 목록 열 헤더를 표시하지 않는다. 카드 높이는 **썸네일 + 버튼 4종**으로 끝난다(`PdfCoverItem.tsx`, 2026-11-10).

- 썸네일 하단에 2줄 제목 띠(`pdf-cover-title-row`, 검정 `rgba(0,0,0,.62)` 배경·흰 글씨)가 올라간다. 제목이 한 줄이어도 띠 높이는 2줄 기준으로 고정한다.
- 정보 오버레이(`pdf-cover-info-overlay`, 검정 `rgba(0,0,0,.72)`)는 제목 띠를 제외한 썸네일 나머지를 덮고 태그·문서정보·열린시간·최종페이지·파일 크기를 순서대로 표시한다. 평소에는 `visibility: hidden`이다. 오버레이 안 태그는 항상 어두운 테마 색을 쓴다.
- 마우스 오버(`@media (hover: hover)`)로 오버레이가 나타난다. 호버가 없는 모바일·태블릿을 위해 썸네일 우상단의 ⓘ 버튼(`pdf-cover-info-toggle`, `aria-expanded`)이 같은 오버레이를 토글한다. 토글이 열린 동안에는 마우스가 벗어나도 유지된다. 오버레이의 빈 곳을 누르면 문서를 연다.
- 최종페이지는 오버레이를 처음 요청할 때(오버/토글) `viewerStateApi.get`의 `page`로 한 번 읽는다(뷰어가 저장하고 책을 다시 열 때 복원하는 값). 카드마다 요청을 보내지 않기 위함이다. 저장 기록이 없거나 1쪽이고 열람 기록이 없으면 `—`를 표시한다. 뷰어는 `reading_progress`(`progressApi.save`)를 쓰지 않으므로 이 값을 읽지 않는다(2026-11-11 수정 전에는 이 테이블을 읽어 늘 `—`였다).
- 썸네일 바로 밑에 자동태그·태그관리·폴더이동·삭제 버튼 4종이 구분선 없이 균등 4분할(`grid-auto-flow: column; grid-auto-columns: 1fr`)로 붙는다. AI 자동태그 또는 파일 동작이 없는 화면에서는 남은 버튼만 균등 분할한다.

검색·AI 자동태그 사이 간격은 12px, AI 자동태그·보기 전환 사이는 24px이다. 클립 메뉴와 마이클립 제목 아이콘은 같은 색을 사용한다.

### 대규모 목록의 표시 범위

`FolderPage`, `SearchPage`, `TagPage`의 목록과 표지는 [LibraryBookCollection](../src/front/components/LibraryBookCollection.tsx)이 그린다. 큰 목록은 화면 근처 묶음만 붙인다. 나머지는 측정한 높이의 자리만 남긴다. 키보드 포커스 주변과 드래그 시작 지점은 작업 중에 유지한다.

- [LibraryBookItem](../src/front/components/LibraryBookItem.tsx)은 그 책에 붙은 태그의 색과 아이콘만 비교한다. 동작 콜백은 마지막 커밋의 값을 읽는다.
- [BookThumbnail](../src/front/components/BookThumbnail.tsx)은 표시 범위 안에서 최대 6개 요청을 진행한다. 생성 중 표지는 지연 후 다시 읽는다. HTTP 200 응답을 디코딩하지 못하면 한 번만 자동으로 다시 요청하고 실패 시 수동 재시도를 표시한다.


### 태그 입력·기본 색상 (2026-10-02)

태그관리 입력란은 자동 포커스를 하지 않는다. 라벨과 테두리는 비포커스 시 회색, 포커스 시 파란색이다. 안내는 “태그 추가 또는 목록에서 선택”이며 색상 옆 추가 버튼, Enter, 목록 선택으로 추가한다. IME 조합 중 Enter는 추가하지 않는다. 새 태그는 기본 `#3b82f6`, 직접 선택한 색상은 새 태그에 저장하고 다음 입력에서도 마지막 선택 색상을 유지한다. 기존 태그의 지정 색상과 같은 색을 가진 여러 태그는 그대로 유지한다.


태그관리 Dialog는 자동 포커스를 하지 않으며 입력칸 테두리와 라벨은 초기 회색이다. 입력칸 hover 또는 focus 시 둘 다 `#3b82f6`로 바뀐다. 추가 버튼은 빈 입력에도 파란색으로 활성화되어 있으며 빈 입력 클릭은 입력칸으로 포커스만 이동한다.

태그 입력 라벨은 shrink=true로 테두리 위에 항상 표시하고 안내 문구도 초기부터 표시한다. placeholder는 text.secondary 회색과 opacity 1을 사용한다.


태그관리 추가는 태그 관계와 새 태그 색상 저장이 완료된 뒤에만 대화상자 목록에 표시한다. 색상 선택은 `pdfit.tag-input-color`에 기억해 추가 완료·창 재진입·새로고침 뒤에도 유지한다. 저장된 선택이 없을 때만 파란색이다. 폴더 모델은 최초 파일 스냅샷이 있으면 후속 갱신에서 전체 로딩 화면으로 바꾸지 않아 기존 목록과 태그 창·표지를 유지한다.



2026-10-06 화면 갱신: TagChip 아이콘은 # (MUI Tag)이다. 2026-11-10부터 LNB 태그 목록 행은 `#` 문자 대신 태그 색상의 외곽선 태그 아이콘(LocalOfferOutlined, `data-testid="lnb-tag-icon"`)으로 시작하고 이름에는 접두 문자가 없다. 목록은 이름의 유니코드 순이며, 그 맨 앞에 실제 태그가 아닌 "미분류" 행(`data-testid="lnb-untagged"`, 아이콘 LabelOffOutlined, 우측 숫자는 태그가 하나도 없는 문서 수)이 항상 고정된다. 이 행은 `.pdfit-tag-row`가 아니며(삭제·드롭 대상이 아님) `/untagged`(`front/model/untagged.ts`의 `UNTAGGED_PATH`)로 이동해 `TagPage`를 `untagged` 모드로 연다. 미분류 목록에서 문서에 태그를 붙이면 그 문서가 목록에서 빠지고 사이드바 숫자가 `tags-changed`로 다시 계산된다. 숫자는 `tagsApi.countUntaggedBooks()`이며 `totalTagAssignments`(태그 연결 합계)에는 포함하지 않는다. 목록 태그는 파일명 아래에 왼쪽 정렬하고 작업 열에는 태그관리·AI 버튼을 유지한다. 목록 첫 헤더는 파일명, 폴더 검색은 상단 폴더 제목 옆에 둔다.

### 태그 인덱스 페이지 (2026-11-11)
사이드바 태그 머리글 행(`data-testid="lnb-tags-section"`)의 합계 숫자 왼쪽에 인덱스 아이콘 버튼(`data-testid="lnb-tag-index"`, ViewQuiltOutlined)이 있다. 머리글 행 자체가 접기/펼치기 버튼이므로 클릭은 `stopPropagation()`으로 행에 올라가지 않게 하고 `/tag-index`(`front/model/tagIndex.ts`의 `TAG_INDEX_PATH`)로 이동한다. 이 경로의 `TagIndexPage`는 태그 하나를 카드 한 장(`data-testid="tag-index-card"`, `data-tag`)으로 그린다. 카드 위쪽은 태그 이름(`tag-index-card-title`, `/tag/:name` 링크, 태그 색 상단 선·아이콘, 책 수 `tag-index-card-count`), 안쪽은 책 제목(`tag-index-book`, 파일명에서 `.pdf` 제외, 0.72rem)이다. 제목을 누르면 목록의 파일명 링크와 같이 `openViewer`로 열린다(수정키·가운데 클릭은 브라우저 기본 동작). 카드는 핀터레스트식으로 배치한다. 단 수는 그리드 너비로 정하고(한 단 최소 250px, 간격 16px, ResizeObserver), 카드를 `position: absolute`로 두고 실제로 잰 높이(`offsetHeight`)로 위치를 계산한다. 카드를 사이드바와 같은 이름의 유니코드 순으로 훑으며 첫 줄은 왼쪽에서 오른쪽으로 놓고, 그다음 카드부터는 그 시점에 바닥이 가장 위인 단 아래에 놓는다(같으면 왼쪽 단). 그래서 읽는 방향은 왼쪽→오른쪽으로 전개한 다음 아래로 내려간다. DOM 순서는 태그 순서 그대로라 탭 이동·스크린 리더 순서가 바뀌지 않는다. 첫 배치 전에는 `visibility: hidden`이고, 글꼴 로딩 등으로 카드 높이가 바뀌면 다시 놓는다. 태그 이름은 사이드바, 상세 제목, 책 표지·목록, 뷰어, 관리·선택 화면에 저장된 값 그대로 표시한다. 카드 안 책은 제목 순(숫자는 수 크기 순)이다. 한 책이 여러 태그를 가지면 그 태그들의 카드에 모두 나오므로 머리글 칩의 숫자("책 연결 N건")는 책 수가 아니라 태그-책 연결 수이고 사이드바 `tag-assignment-total`과 같은 값이다. 미분류 문서는 태그가 아니므로 카드에 없다. 데이터는 `tagsApi.listIndex()`(서버 `GET /api/tags/index`, 하이드레이트된 캐시가 있으면 `listCachedTagIndex`)이며 `tags-changed`·`folders-changed`에서 조용히 다시 읽는다.

### 폴더 이동 및 삭제 확인 UI (2026-10-06)
폴더 이동창은 파일명을 별도 줄로 표시하고, 드롭다운 대신 폴더 아이콘과 라디오 선택 상태가 있는 목록을 사용한다. 삭제 확인의 취소 버튼은 error 색상, 삭제 버튼은 error.dark 기본 배경과 error.main 호버 배경을 사용한다.

무료판 PDF 자동 분류 안내: 유료 이용권 결제 시 AI 자동 태그를 사용할 수 있습니다. (2026-10-06 문구 수정)

폴더 이동 선택기: 폴더 검색 + 40px 밀도 목록, 고정 224px 높이 내부 스크롤, 선택 폴더 하단 표시.

태그 표시: 목록 파일명 아래는 테두리 없는 #태그명(plain). 사이드바와 관리 칩은 태그 외곽 안에 #을 배치한 HashTagIcon을 사용한다.

라이트 전체 팔레트(2026-10-06): 크림 canvas #fffdf9/사이드바 #fff6e8, 흰 surface, 본문 #30343b, 설명 #626975, 중립 구분선 #e5e1da, 파란 primary #2563eb. 다크 팔레트는 기존 유지.

사용자 흰색/회색 참조 반영: 라이트 sidebar #ffffff, canvas #f7f7f7, 구분선 #dedede, 내비게이션 강조 #ededed. 크림 팔레트를 대체하며 메인 목록도 같은 canvas를 사용한다.

최종 선택 퓨어 화이트: sidebar/canvas/surface #ffffff, divider #edf0f4, 선택 내비게이션 #edf4ff.
라인 화이트 개선: 흰 배경, 선명한 sidebar 경계 #ccd3dd와 연한 파일 구분선, light 파일명 550, 주요 업로드 contained blue, 보조 버튼 gray, 공용서재/태그/폴더/클립 아이콘 blue #2563eb.
Adobe 참조 영역 구조: sidebar white, main canvas #f8f8f8, sticky controls canvas 동일, cards/dialogs white, 영역 경계 #d2d2d2, 파일 구분선 #e8e8e8. 보조 행 링크/아이콘 gray, 선택 강조 및 주요 버튼 blue.
홈 라이트 카드의 별도 파랑/초록 그라데이션 제거. 흰 surface와 중립 text/border 사용, 카드 아이콘만 옅은 블루 강조.
사이드바 로고/이름은 / 홈으로 가는 Router Link. 접근성 이름 메인화면으로 이동, focus-visible outline, 설정 버튼은 별도 영역.
홈 시작 화면: 절제된 제목/설명, 2개 라이브러리/클립 카드, 실제 폴더명·PDF 수 목록. 홍보 그라데이션/대형 로고/기술 배지 제거. 기존 navigationGuard 및 폴더 이벤트 유지. 색상은 theme 기반으로 dark/light 대응.
사용자 요청으로 홈 기존 홍보 구성 복원: hero/로고/핵심가치 2개/기능 3개/소스 영역 유지. 라이트는 흰 카드와 중립 설명 색상, 파란 포인트. 시작 화면 폴더 목록 제거. 기존 번역/홈 로고 링크 유지.
빈 폴더 문구: 아직 문서가 없습니다. 문서를 여기로 끌어오거나 업로드 버튼을 눌러 추가하세요. 하단 업로드 문구 통일. 업로드/새로고침 160ms 배경 전환, 모드별 명시 호버 적용.
이동 대상은 locale 이름순 numeric 정렬, 40px 행 최대 5개(202px 테두리 포함), 적은 폴더는 높이 자동 축소, 선택 전 하단 중복 안내 숨김. 빈 문서 안내 드래그하거나 문구 및 일반 문서 아이콘 사용.
업로드/새로고침은 두 모드 동일 primary outlined 및 호버. 폴더 수는 minWidth32 right/tabular-nums, 모든 행 pr7, root 삭제 버튼 자리 24px 예약으로 동일 기준선 유지.
로컬 무료 UI 확인 링크 /?preview=trial. 실제 계정 데이터를 이용하며 서버 결제 상태 변경 없이 UI만 무료체험으로 투영. 로컬 하단 배너로 종료 가능.
문서 태그 plain 표시에서 삭제 아이콘 활성화. 표지 및 목록에서 onTagDelete 연결, 기존 문서별 관계 삭제 및 실패 복구 API 사용.

개별 AI 태그 권한이 없는 계정의 태그 관리창은 태그 입력란 아래에 이용권 안내를 표시한다.




무료체험 문서 목록의 태그 작업 열은 데스크톱과 모바일 모두 96px로 고정한다. FolderPage와 TagPage는 compactTagActions를 제목과 행에 동일하게 전달해 정렬을 유지한다. 유료 목록은 기존 열 너비를 유지한다.

유료 목록의 태그 작업 열은 120px로 고정하고, 시간 열은 무료/유료 모두 142px로 고정한다. 연도가 다른 날짜의 년월일 표시 공간을 유지하면서 화면 확장에 따른 열 여백 증가를 방지한다.

무료와 유료 문서 목록은 동일한 열 템플릿을 사용한다. 태그 열은 모두 120px이며 화면 너비가 같으면 이용권 전환에 따른 모든 열 너비와 위치가 유지된다. 한국어 documentInfo 표시는 파일정보로 변경하고 fileSize는 파일 크기를 유지한다.


폴더 및 태그 페이지의 태그관리 모달은 TagChip의 hashLabel을 사용해 # 태그명으로 표시한다. 기존 테두리, 색상, 삭제 버튼을 유지한다.


## viewer-mode-transitions
단일 페이지와 연속 스크롤은 동일한 페이지 DOM과 캔버스를 재사용한다. 단일 모드는 현재 페이지 이외의 셸을 display:none으로 숨긴다. 전환 시 useLayoutEffect에서 컨테이너 scrollTop을 초기화해 연속 모드의 스크롤 오프셋이 단일 화면을 밀어내지 않게 한다. 두 페이지 모드는 기존 구조와 최근 페이지 렌더 캐시를 사용한다.

두 페이지 모드의 짝은 읽는 사람이 고른다. `paired`(1,2),(3,4)가 기본이고 `alone`은 표지 단독(1),(2,3)이다. 행 규칙은 `@pdfgpu/core@0.1.11`의 `normalizeViewerPage(page, count, 'double', pairing)`와 공유 reducer의 `pairing` 상태(`setPairing` 이벤트)가 정한다. PDF.js 뷰어는 `goToPage`·이전/다음·키·휠을 모두 이 규칙으로 정규화한다. GPU 뷰어는 생성 옵션 `spreadPairing`과 `controller.setSpreadPairing`을 쓴다. `front/viewer/spreadPairing.ts`는 보이는 행, 마지막 행, 저장된 선택(`localStorage` `pdfit.viewer.spreadCover`), 전환 기억만 맡는다. 0.1.10에서는 코어가 표지 단독만 알아서 PDF.js 뷰어가 (1,2) 다음에 (2,3)을 보여 줬다(대조 실험 `apps/pdfit/tests/reports/pdfgpu-0110-integration/20261112_key-spread-control/negative-control-head-components.json`). 0.1.11 전까지는 PDFit 쪽 우회로 막았다.

짝을 바꾸면 현재 페이지가 들어 있는 새 행의 선두로 간다. 그대로 두면 왕복 전환할 때 앞으로 밀린다((2,3) → (1,2) → (1)). 그래서 두 뷰어 모두 `SpreadToggleMemory`(전환 전 페이지와 착지한 선두 하나)를 둔다. 착지한 뒤 이동 없이 다시 바꾸면 전환 전 페이지의 행으로 돌아간다. 범위는 뷰어 인스턴스 하나이고, 이동하면(현재 페이지가 착지 선두와 달라지면) 무효가 된다. GPU 뷰어는 컨트롤러가 바뀔 때 비운다.

GPU 뷰어는 `@pdfgpu/core@0.1.10`부터 코어가 포커스된 뷰포트에 페이지 넘김 키를 직접 연결한다. PDFit의 window 키 리스너는 `defaultPrevented`인 이벤트를 건너뛰어 뷰포트 밖에 포커스가 있을 때만 이동을 맡는다. 이 처리가 없으면 뷰포트 포커스 상태에서 PageDown 한 번에 두 페이지가 넘어간다(같은 대조 실험에서 1→3).

PDF.js 뷰어는 큰 파일을 구간(range)으로 나눠 받는다. 페이지를 넘기다 한 구간 요청이 실패하면(서버 재시작 중 502, 연결 끊김) 렌더가 실패하고 캔버스가 하얗게 남는다. PDF.js는 실패한 구간을 "요청됨"으로 둔 채 다시 요청하지 않는다(복구 뒤 PDF 요청 0건으로 확인). 그래서 같은 문서 객체로 다시 그려도 소용없다. 페이지 렌더 실패(`PdfPage` `onRenderError`)나 페이지 로드 실패가 나면 `recoverDocument`가 다음 순서로 복구한다.

1. 1바이트 구간 요청으로 서버 응답을 먼저 확인한다. 실패한 열기는 PDF.js 내부에 처리되지 않은 `ResponseException`을 남기기 때문이다.
2. 응답하면 같은 주소로 문서를 새로 열어 바꿔 끼우고 현재 페이지부터 다시 불러온다. 페이지·배율·보기 방식은 그대로다.
3. 실패하면 1·2·4·8초 간격으로 다시 시도한다.

교체된 옛 문서의 페이지에서 나는 렌더 오류는 무시한다(`currentDocPagesRef`). 주소가 바뀌거나 뷰어가 닫히면 `generation`이 바뀌어 대기 중인 복구가 취소된다. 메모리로 통째 받은 작은 파일은 대상이 아니다.

두 뷰어의 휠 처리(페이지 모드 넘김, 손 도구 팬, GPU 휠 전달)는 `useNonPassiveWheel`로 `{ passive: false }` 네이티브 리스너에 붙는다. React `onWheel`은 passive라서 그 안의 `preventDefault`가 무시되고, 휠을 한 칸 굴릴 때마다 콘솔 오류가 하나씩 쌓였다.

GPU 뷰어는 저장된 페이지를 `loadPhase === 'ready'`에서 적용한다. 미리보기를 그리는 `rendering` 단계에서도 이동은 이미 되고, 0.1.10에서는 `ready`가 늦게 오기 때문에, 그 사이에 넘긴 페이지를 저장된 페이지로 되돌리는 일이 생겼다(가로 스와이프 1→2→1). 이제 첫 적용 전에 활성 페이지가 1에서 벗어나면(툴바·키·휠·스와이프 어느 경로든) 그 컨트롤러에서는 저장된 페이지·스크롤을 적용하지 않는다. 키는 컨트롤러 인스턴스(문서마다 하나)이고 컨트롤러가 바뀌면 판정을 다시 한다. 이후 북마크 메시지처럼 초기 페이지 값 자체가 바뀌면 그대로 적용한다. 대조 실험: `apps/pdfit/tests/reports/pdfgpu-0110-integration/20261112_snapback-control/`.

기본 뷰어의 대용량 range 로딩은 전체 파일 다운로드 퍼센트가 첫 페이지 준비 상태를 의미하지 않으므로 불확정 게이지와 첫 페이지 준비 안내를 사용한다. 작은 파일의 완전 다운로드 게이지는 기존 퍼센트를 유지한다.

태그 분류 표지 카드도 폴더이동 및 삭제 액션을 표시하고 기존 확인 모달로 연결한다. 파일 자동분류는 유료 권한이 있을 때 표시하고 저장 후 태그 목록을 갱신한다. 카드 아이콘 버튼에 접근성 이름을 지정해 터치 환경에서도 식별한다.

## Background tasks

`src/server/tasks/` is a general periodic-work layer in the shared package, so the local
runtime and a hosted runtime run the same scheduler, queue, and worker pool. Thumbnails
are its first job; later periodic jobs reuse it unchanged.

| File | Role |
| --- | --- |
| `taskProtocol.ts` | The standard contract: `TaskEnvelope` (`id`, `type`, `key`, `script`, `payload`, `priority`, `timeoutMs`), `TaskScript` (`run(payload, context)`), `TaskOutcome`, and the two worker messages |
| `taskQueue.ts` | Pending tasks: highest priority first, submission order within a priority, one entry per `type` + `key`, bounded (100,000) |
| `taskWorkerHost.ts` | The worker-thread entry shared by every task type. It imports the module named by `envelope.script` once per worker and calls its default export's `run` |
| `taskWorkerPool.ts` | Fixed number of worker threads, which is the parallelism budget for all jobs together. A task past its timeout has its worker terminated and replaced; an idle worker is terminated after 60 s; a worker is recycled after 200 tasks |
| `taskScheduler.ts` | Registers `PeriodicTaskDefinition`s, plans on a timer, dispatches to the pool, and reports status |
| `backgroundTasks.ts` | Runtime-neutral entry: `createPdfitTaskScheduler(options)` with the shared defaults, and `readPdfitTaskSchedulerEnvironment(env)` for the `PDFIT_TASK_*` variables |

Scheduling rule: every `intervalMs` the scheduler calls each definition's `plan()`,
drops everything that type still had pending, and queues the new plan. A task that is
already in a worker finishes there and is not queued again. If `plan()` throws, the
previous queue of that type stays. Between ticks, `scheduler.submit(type, task)` adds
one task; with `INTERACTIVE_TASK_PRIORITY` it runs before the periodic backlog.
Equal-priority tasks run in the order they were planned, so a job that must not wait
behind a large backlog of another job plans with a higher priority.

Adding a job:

1. Write a task script whose default export is `defineTask({ async run(payload) { ... } })`.
   It runs in a worker thread; payload and result must be structured-cloneable.
2. Write a `PeriodicTaskDefinition`: `type`, `script` (module URL), `plan()` returning
   `{ key, payload, priority? }[]`, optional `timeoutMs`, `prepare`, and `onSettled`.
   `prepare(task)` runs on the main thread just before dispatch and returns the payload
   the worker receives. Inputs that must be fresh at run time (an access ticket, a
   token) are produced there instead of waiting in the queue. A task being prepared
   holds its worker slot; a `prepare` that throws settles the task as failed.
3. Register it on the scheduler. The local runtime does that next to the thumbnail job
   in `bootstrap/createCommonRouters.ts`.

Hosted runtime: the local assembly (`backgroundTasks` option) only exists on the
`booksRoot` path, which a hosted server does not use. A hosted server builds its own
scheduler from the same entry and registers its own definitions:

```ts
const scheduler = createPdfitTaskScheduler(readPdfitTaskSchedulerEnvironment(process.env));
scheduler.register(accountThumbnailJob);   // its own plan(), any task script
scheduler.start();
// mount createTasksRouter(scheduler) behind the server's own authentication
```

What differs per edition is only the job definition: which items exist (`plan`), where
a result is stored, and who may read it. The local thumbnail job lists a directory and
writes files; a hosted job lists an account's library and stores results per account.
The hosted service does this for Drive libraries: its job plans from each active
account's library index, `prepare` issues a one-time loopback URL so no credential
reaches a worker, and results go to a per-account subfolder of its data volume.
The hosted service does this for Drive libraries: its job plans from each active
account's library index, `prepare` issues a one-time loopback URL so no credential
reaches a worker, and results go to a per-account subfolder of its data volume.

## Server thumbnails

`src/server/thumbnails/` renders page 1 of each library PDF to a 360 px wide JPEG.

* `thumbnailTask.worker.ts` is the task script. PDF.js (`pdfjs-dist` legacy build) reads
  the source in 256 KB ranges and draws on `@napi-rs/canvas`; the result is written to a
  temporary file and renamed. The source is `{ kind: 'file', path }` or
  `{ kind: 'http', url, headers }`, so a hosted job can render a PDF behind a storage API
  that honours `Range` (for example with a bearer token) using the same script,
  exported as `THUMBNAIL_TASK_SCRIPT_URL`.
* `thumbnailStore.ts` owns the file naming. A thumbnail is
  `<sha1(folder NUL filename)>.<mtimeMs>-<size>.v<format>.jpg` directly inside
  `THUMBNAILS_ROOT`. There is no database state. A changed PDF has a new stamp, so it has
  no thumbnail under its current name and the next plan renders it.
* `thumbnailTask.ts` is the job definition. `plan()` lists the library with asynchronous
  I/O, queues every PDF without a current thumbnail, and deletes thumbnail files that no
  longer match any PDF. Deletion is skipped when the listing was incomplete or empty,
  because that usually means the library volume is offline. A missing library root
  fails the plan.
* A failed render writes `<...>.failed` (JSON with the error). The PDF is skipped while
  that marker is younger than 24 hours and the file is unchanged, then tried again.
* `THUMBNAIL_FORMAT_VERSION` is part of the file name; raising it re-renders everything.

The folder router's thumbnail route first looks the file up by the client's `v` stamp
(no library I/O). On a miss it stats the PDF, serves the current thumbnail if there is
one, and otherwise submits the task with interactive priority and answers `202`.

The cover card (`ServerCoverThumbnail` in `PdfCoverItem.tsx`) shows the `<img>`; on a
load error it fetches the same URL to read the status, shows "preparing" for `202`, and
asks again after 3, 6, 12, 30, then every 60 seconds while the card is on screen.

Memory: rendering allocates and frees large image buffers in worker threads. With
glibc's default dynamic thresholds the freed memory stays in the process heap. The
standalone entrypoint starts Node with `MALLOC_MMAP_THRESHOLD_=65536` and
`MALLOC_TRIM_THRESHOLD_=131072`; measured on 120 library PDFs with 2 workers, resident
memory after the batch was 367 MB without and 117 MB with these settings (peak 692 MB
vs 414 MB, same duration). `MALLOC_ARENA_MAX=2` alone made no difference. A hosted
image that enables background tasks should start Node the same way.

### LNB 제목 검색 (2026-11-10)

LNB 상단(앱 이름 헤더 바로 아래, 스크롤 영역 밖)에 검색창과 검색 버튼이 고정되어 있다. `role="search"` 폼이며 테스트 훅은 `lnb-search`, `lnb-search-input`, `lnb-search-submit`, `lnb-search-clear`다. 입력이 비어 있으면 버튼은 비활성이고 Enter·버튼 모두 `/search?q=<검색어>`로 이동한다. 모바일 드로어는 제출 후 닫힌다. `/search`에서는 입력값이 주소의 `q`와 동기화되고, 다른 페이지에서는 입력 중이던 값을 유지한다.

검색 대상은 책 제목(확장자 제외 파일명)뿐이며 부분 문자열, 대소문자 무시, NFC 정규화 기준이다. 검색어가 초성(ㅇㅂ 등)이면 `books.title_choseong`(한글 음절을 초성으로 바꾸고 공백을 뺀 값)과 제목을 동시에 찾는다. 안내 문구는 한국어에서 `책 제목 검색 (초성 가능)`이다. 조회는 파일 시스템이 아니라 DB다(서버는 `books` 테이블, 호스팅 런타임은 IndexedDB 스냅샷). 규칙은 `docs/api.md`의 Title search endpoint 참고.

`front/pages/SearchPage.tsx`는 별도 결과 페이지다. 헤더에 건수(`search-result-count`), 목록/표지 보기 전환, 행마다 폴더 위치 버튼과 태그를 보여 주며 폴더·태그 변경 이벤트에서 같은 검색어로 다시 조회한다. 결과 상한(500)에서 잘리면 `search-results-limited`로 전체 건수를 알린다. `PdfCoverItem`의 `onTagDelete`, `onManageTags`, `onMove`, `onDelete`는 선택값이라 넘기지 않으면 해당 버튼을 그리지 않는다.

2026-11-13부터 검색 결과도 폴더·태그 페이지와 같은 문서 조작을 제공한다(목록 행·표지 카드 공통: 태그 인라인 삭제, 태그관리, AI 자동태그, 문서 정보, 이동, 삭제). 공통 로직은 `front/components/useBookLibraryActions.tsx` 훅에 있다. 훅은 목록 상태(`books`)를 호출한 페이지에서 받아 낙관적으로 갱신하고(삭제 시 제거, 이동 시 폴더명 교체, 태그 변경은 `tagsOf`가 돌려주는 덮어쓰기 맵), 이동·삭제 확인·태그관리·문서 정보 다이얼로그와 `TagNoticeSnackbar`를 `actions.dialogs` 한 덩어리로 돌려준다. 자동태그는 `tagMutation`이 `ai:<identity>`인 동안 해당 카드만 진행 표시하고 끝나면 `reload(true)`로 다시 조회한다. `TagPage`는 태그별 목록 제거 규칙(미분류·현재 태그)이 따로 있어 자체 구현을 유지한다.

알려진 기존 현상: 390px 폭에서 목록 보기의 파일명 열이 0으로 접힌다(`PDF_LIST_MOBILE_COLUMNS` 합계가 폭을 넘음). 폴더 페이지도 같으며 검색 페이지 고유 문제가 아니다.

## 라이브러리 볼륨(NAS) 접근 격리

NAS가 끊기거나 느려도 영향은 **책 열기**와 **실제 폴더의 파일 추가·삭제·이동·갱신**에만 미친다.
pgvector 기반 동작(폴더·파일 목록, 태그, 검색, 북마크, 진행률, 표지 교체, 이미 만든 썸네일)은
볼륨에 접근하지 않는다.

- 라이브러리 디스크 접근은 모두 `services/libraryVolume.ts`의 가드 하나를 거친다
  (`filesystem.volume`). 호출이 8초 안에 답하지 않거나 `EHOSTDOWN`·`ETIMEDOUT`·`EIO` 등을
  내면 15초 동안 디스크를 건드리지 않고 `LibraryOfflineError`로 즉시 거절한다. 동시 호출은
  12개로 제한한다. 멈춘 호출은 실제로 끝날 때까지 자리를 차지한다.
- 이유: 죽은 SMB 마운트의 `stat`은 실패하지 않고 멈추며, 멈춘 호출 하나가 libuv 스레드 하나를
  쥔다. 가드가 없으면 몇 개만으로 로컬 파일 읽기까지 굶는다. 컨테이너는
  `UV_THREADPOOL_SIZE=32`로 가드 한도(12)보다 여유를 둔다.
- `FilesystemService`의 목록·생성·삭제·이름변경·이동은 모두 비동기이며 동기 `fs` 호출이 없다.
  [`listFolders`](../src/server/services/filesystem.ts#createFilesystemService)의 PDF 개수는 디렉터리 항목에서
  계산한다. 목록 읽기에는 전체 반복이 아닌 개별 디스크 호출에만 타임아웃을 적용한다.
  폴더 라우터는 볼륨 오류를 `503 { code: 'LIBRARY_OFFLINE' }`로 답한다. 책 열기
  (`GET /:name/files/:filename`)도 가드 프로브로 즉시 503을 낸다.
- 워처는 볼륨이 오프라인인 동안 변경 이벤트를 무시한다. 응답하지 않는 볼륨은 파일이 사라졌다는
  증거가 아니므로 DB 행을 지우지 않는다. 호출되지 않던 `reconcile`은 삭제했다.
- 썸네일 `find`(클라이언트가 아는 stamp)는 볼륨을 쓰지 않는다. `resolve`·주기 계획·OCR 원본 확인은
  가드를 거친다.

## 태그 편집

- [PostgreSQL 저장소](../src/server/postgres/index.ts)는 `tags.id`와 기존 이름으로 대상을 확인하고 한 문장으로 변경 필드를 갱신한다. `book_tags.tag_id`와 `tag_folder_tags.tag_id`는 같은 ID를 그대로 참조한다. 기존 행의 아이콘은 `tag` 기본값으로 이관된다.
- [아이콘 목록](../src/shared/tagDetails.ts#tag_icon_groups)의 93개 키를 API 입력 검증과 편집 창이 공유한다. 편집 창에서 AI·머신러닝, 데이터·데이터베이스, 인프라·보안, 소프트웨어 개발, 일반으로 나뉜다. 키는 PostgreSQL의 텍스트 열에 저장하며 [TagGlyph](../src/front/components/TagGlyph.tsx)가 사이드바, 태그 제목, 인덱스에 같은 도형을 표시한다.
- [사이드바](../src/front/layout/LNB.tsx)는 요약 응답에 편집 ID가 있는 행에만 수정 버튼을 표시한다. [편집 창](../src/front/components/TagEditDialog.tsx)은 저장 성공 후 [창 간 메시지](../src/front/model/tagDetailsEvents.ts)를 보낸다. 같은 브라우저의 열린 태그 페이지는 새 주소로 바뀌고, 사이드바·인덱스·문서 폴더의 태그 데이터도 다시 읽는다. 이름 기반 주소를 사용하는 이전 외부 북마크는 새 이름으로 갱신해야 한다.
- 태그 이름 변경은 분류 사전을 편집하지 않는다. 이후 자동 분류가 기존 분류명을 제안하면 그 이름의 태그가 다시 생성될 수 있다.

## 태그 폴더

- [PostgreSQL 스토어](../src/server/postgres/index.ts#listTagFolders)는 `tag_folders`에 고정 UUID, 색상, 순서를 저장한다.
  기존 행에는 UUID를 채우고 `tag_folder_tags.folder_name` 외래 키에 `ON UPDATE CASCADE`를 적용한다.
  태그나 태그 폴더를 삭제하면 해당 소속 행이 함께 삭제된다.
- [순서 변경](../src/server/postgres/index.ts#moveTagFolder)은 폴더 쓰기를 직렬화하고 같은 트랜잭션 안에서 이웃 ID를 확인한 뒤 두 폴더를 바꾼다.
  순서가 없는 폴더는 저장된 순서 뒤에 기존 이름순으로 표시한다. 이동 시 현재 목록의 위치를 저장한다.
- [라우터](../src/server/routes/tagFolders.ts#createTagFoldersRouter)는 [공용 프로토콜](../src/common/protocol/tagFolders/index.ts)의 요청을 검증하고,
  성공한 변경에 `tag-folders-changed`를 보낸다. 저장소가 지원하지 않으면 501을 반환한다.
- [프런트 모델](../src/front/model/tagFoldersModel.ts#tagFoldersModel)은 서버 순서대로 목록을 보관한다. 마운트, 새로고침, 주기 동기화,
  `tag-folders-changed`, `tags-changed`에서 목록을 읽는다. [사이드바](../src/front/layout/LNB.tsx#readCollapsedTagFolders)는
  `pdfit.lnb.collapsedTagFolders`의 기존 이름 배열을 `{ ids }`로 변환하고 사라진 폴더를 정리한다.
- 폴더 안에 있는 태그는 일반 목록(`rootTags`)에서 가린다. 태그 행은 `application/pdfit-tag`
  드래그 데이터(`{ tag, fromFolder? }`)를 싣고, 폴더 행만 이를 받는다. 책 행을 태그에 놓는 기존 드롭(`application/pdf-item`)은 종류를
  확인한 뒤에만 반응하므로 두 드래그가 섞이지 않는다. 폴더를 누르면 접기·펴기만 하고 이동하지 않는다.
- 태그와 태그 폴더는 오른쪽에 버튼 자리를 남겨 둔다. 그 영역에 마우스를 올리거나 키보드로 버튼에 포커스를 옮기면
  해당 행의 버튼이 보인다. 태그를 선택해도 공유·수정 버튼은 따로 표시하지 않는다. 호버를 지원하지 않는 기기에서는 버튼이 항상 보인다.

## 즐겨찾기

- 저장: `book_favorites(folder, filename, created_at, PK(folder, filename))`. `ensureSchema()`가 만든다.
  키는 책 하나(`folder`, `filename`), 범위는 라이브러리 전체, 수명은 책 행과 같다.
- 목록은 `books`와 조인한다(`listFavoriteKeys`, `listFavoriteBooks`). 파일 시스템은 읽지 않는다. `setFavorite(…, true)`는
  `books`에 있는 책에만 행을 넣고(`INSERT … SELECT FROM books`), 이미 있으면 처음 표시한 시각을 유지한다.
- 파일 존재 동기화는 새 점검을 만들지 않고 기존 지점에 얹는다: `purgeFile`/`purgeFolder`가 `book_favorites` 행도
  지운다(감시기 삭제 처리, 파일 삭제, 폴더 삭제, 이동). 이때 `favorites-changed`를 SSE로 알려 열려 있는 화면이
  다시 읽는다. 오프라인 볼륨에서는 감시기가 purge를 건너뛰므로(`isOffline()`) 즐겨찾기도 지워지지 않는다.
- 프런트: `model/favoritesModel.ts`가 키 집합을 들고 낙관적으로 토글한다. 카드·행의 `FavoriteToggle`은
  `useSyncExternalStore`로 자기 책의 상태(원시값 `on|off|unavailable`)만 구독하므로 책 단위 메모와 충돌하지 않고,
  한 책을 토글해도 다른 카드는 다시 그려지지 않는다. `load()`는 사이드바 마운트, 새로고침, 주기 동기화, 서버
  이벤트에서 목록을 통째로 교체하되 토글이 진행 중인 책의 낙관 상태는 유지한다. 서버가 501이면 `unavailable`이 되어
  별과 사이드바 항목을 그리지 않는다.
- 보기: `/favorites`는 `TagPage`의 `favorites` 모드다(`untagged` 모드와 같은 구조). 모델이 한 번 로드되기 전에는 모든
  책이 '꺼짐'으로 읽히므로 목록 필터는 `isLoaded()` 이후에만 동작한다.
