# Constraints

The shared [contents popup](api.md#table-of-contents-endpoints) exposes the named
**Table of contents** dialog. **View log** toggles the `pdf-outline-progress`
panel over the bottom of `pdf-outline-list`. **Build from text** opens the
**Outline text** textbox. Imported drafts only enter storage after an explicit save.

The Free [page text popup](usage.md#page-text-popup) exposes the non-modal **OCR**
dialog, a plain textarea named **Page text (Markdown)**, and named page arrows.
`page-ocr-dialog` anchors the same window across page changes. `page-ocr-scroll`
contains OCR Markdown and `page-speech-script`. `page-speech-progress-box` and
`page-speech-line` expose `data-tts-state` as `pending`, `requested` or `received`.
The footer playback control uses `page-ocr-speech` or `page-ocr-speech-stop` while audio
is preparing. **Prepare script** appears beside it until the script arrives.
**Read aloud** can join a pending script request. Each `page-speech-progress-box`
accepts clicks in all three audio states. Editing locks the buttons. [Browser scenario](testing.md#page-text-popup)

The Free [translation popup](api.md#page-translation-local-runtime) exposes the
**Translation** dialog, **Source language** and **Target language** comboboxes,
**OCR** and **Manual input** radios, and the **Original text** textarea when
manual input is selected. **Run OCR** appears beside the source choices when
the page lacks saved OCR text. **Translate** runs the selected source. **Edit**,
**Done**, and **Cancel** control the **Translation result** textarea.
`page-translation-open` identifies the toolbar button and `page-translation-result`
identifies the rendered Markdown.
[Browser scenario](testing.md#page-translation)

**Move canvas** is a toggle button. While pressed it exposes an action group
with the same name and three localized buttons for reset and left and right
alignment. `viewer-canvas-frame` marks the fixed boundary and
`pdfgpu-page-shell` marks each rendered page. [Browser scenario](testing.md#canvas-movement)

## Tag folder controls

The shared [sidebar](../src/front/layout/LNB.tsx) consumes the server’s folder order and uses the folder ID for collapsed state. `lnb-tag-folder` identifies each row. The edit and arrow buttons include the folder name in their accessible labels. `lnb-tag-folder-icon` exposes the color for browser verification. [Scenario](testing.md#tag-folder-editing)

* PDFium bitmap output stays in native BGRA order and is converted to RGBA exactly once. Do not combine `FPDF_REVERSE_BYTE_ORDER` with the existing BGRA-to-RGBA conversion because it corrupts red and blue channels in color-heavy PDFs.

* Shared metadata owns book and library data. Store book comments separately from clips and their clip memos.
* Keep shared metadata tables separate from application settings tables.
* Do not let service composition import viewer entry composition directly.
* Do not let viewer composition import service layout, LNB, home, folder, or tag routes.
* Do not let common server bootstrap import app-owned settings storage.
* Keep app composition on `client/service`, `client/viewer`, `client/shared`, `server`, and `server/postgres`.
* The Free AI Settings form and API consume `common/protocol/book-bot` for identical token-window validation. The viewer and router share its progress frames, attachments and confirmed edit protocol. [Bot API](book-bot.md#api)
* The Free AI Settings form and API use [`common/protocol/ai-model`](../src/common/protocol/ai-model/index.ts#isAiModelTimeoutMinutes) to validate the whole-minute model deadline. The storage default and the deadline for calls without an override both use the same 20-minute value.
* Free Settings와 검색 화면은 `common/protocol/embedding-search`의 후보 설정과 검색 결과 형식을 공유한다. `semantic-search-results`는 **의미 검색** 패널의 결과 목록이다. **검색 출처** 콤보박스와 **코멘트 열기** 버튼은 접근 가능한 이름으로 찾아야 한다. [의미 검색](content-search.md#의미-검색)
* Hosted variants must use `createPdfitServer`,
  `createPdfitMetadataRouterMounts`, and `createPdfitRemoteFoldersRouter`.
  Storage, authentication, and billing belong in adapters; HTTP validation and
  API response contracts must not be copied into an app module.
* Consumer: `apps/pdfit` service entrypoint. Invariants: `pdfit.language` wins over browser detection, unsupported or absent browser language resolves to English, and the selector updates the same external model before and after authentication.
* Treat `front/*` as compatibility-only during migration; new app code must not target it.
* IndexedDB is an optional cache, never metadata authority. Its database name is scoped by
  authenticated account, and deleting it triggers remote hydration.
* Local PDFit composition must not enable the hosted IndexedDB metadata adapter.
* Hosted metadata writes use an account-scoped IndexedDB outbox. Progress and viewer-state
  rows coalesce to the latest state; network/5xx failures remain queued, while terminal 4xx
  responses are removed and trigger authoritative cache hydration.
* `PdfGpuViewer` owns the PDFium controller/resource lifecycle; React reads its
  stable external snapshot through `useSyncExternalStore` and must not mirror
  viewer state into `useState`.
* Consumer: the integrated app `client/viewer` entry. Invariants: the viewer keeps
  `/viewer/:folder/:filename`, existing viewer-state payloads, semantic toolbar
  roles, and a WebGPU requirement for document rendering. The **Deskew** toolbar
  button exposes its current state through `aria-pressed`.
* Consumer: the PDF.js and GPU local viewer toolbars. [Document scan](api.md#document-scan) uses one server job per book and shares the runtime's OCR capacity. Browser locators use the named `Scan status` button and dialog, `Scan start page` spinbutton, scan progress bar, and in-flight summary button. The summary opens the named `Pages in progress` dialog, whose list items show only in-flight page numbers. In `Scan status`, each page button's accessible name includes its number and known status. The title bar has a single named `Close` button.
* Both engines expose **Clips** in the **PDF annotation tools** complementary
  landmark. The control's `aria-pressed` reports capture mode and `aria-expanded`
  reports list visibility. The captured rectangle and thumbnail keep their existing format.
  **Collapse tool palette**, **Expand tool palette**, and **Move tool palette**
  belong to the same landmark. The clip list landmark contains **Move clip list**,
  **Close** and the **Resize popup** button in the lower right corner.
  Moving or resizing the list preserves the PDF viewport width and fit zoom.
  The card navigates to its page. Keep the buttons for border color, fill,
  comment and deletion separate from the navigation button. Only clip mode
  shows the list, resize handles and lower-right clip controls. The buttons
  brighten on hover or focus. In reading mode, hover or click to read a
  comment. Leave the underlying page available for selection and panning.
  In **Fill inside**, choose **No fill** and save to clear the background.
  The border, comment and capture stay in place. Choosing another color
  restores the last saved opacity.
* Text boxes expose **Add text** as a pressed-state toggle in **PDF annotation
  tools**. A selected box exposes the **Text box formatting** group only while
  the text tool is active. [Text box browser locators](testing.md#text-boxes)
* Consumer: bookmark preview plus folder/tag `PdfListItem` rows. Invariants: a book key is
  exactly `(folder, filename)`; at most one named viewer is reused for that key; an explicit
  bookmark page is delivered as a message rather than by reloading the existing viewer; and
  a command received before PDFGPU is ready remains the adapter's pending initial page.
* Consumer: shared cover cards and My clips. `pdf-cover-clips` opens the book-scoped
  `book-clips-dialog`. Both book and library grids use `bookmark-library-card`
  and `bookmark-preview-dialog`. `clip-text-pane` is the separate OCR dialog.
  The memo editor writes the existing clip comment field on Save.
* Consumer: shared cover cards. Scope the auto-classify button to `pdf-cover-tags`
  and locate Comments and File actions inside `pdf-cover-actions` by accessible name.
  File actions opens a menu. Comments opens a dialog with five complete posts
  per page. Scope each post's edit and delete controls to its article.
  `book-comments-content` scrolls independently of the heading and page controls.
* Consumers: [folder](../src/front/pages/FolderPage.tsx#FolderPage) and other shared library views.
  `folder-list-toolbar` contains `folder-document-count` and the named list and
  cover view buttons. Locate a row by its filename link in a list item, or a cover
  by the filename link in `pdf-cover-card`. File actions and automatic tagging
  target one book from either view.
* Consumers: PDF.js and PDFGPU viewers. [FloatingBookComments](../src/front/components/book-comments/BookCommentsDialog.tsx)
  shares the book comments protocol and board with the cover card. Keep the floating
  window within the viewer body and leave the PDF and toolbar interactive. The
  title drag handle and named **Resize popup** button use the shared
  [viewer popup geometry](../src/front/hooks/useViewerPopupGeometry.ts#useViewerPopupGeometry).
  Browser preferences are scoped to the book. Attached images occupy the article
  width and use the file name as their accessible name.
* Consumers: both viewers' **Bot** dialog. Use the named status region for generation and apply results, the **Tool calls** disclosure button and named list for tool activity, the **Attach images** dialog for previews, and the **Apply** button for a saved edit. Page citations use the active engine's navigation callback and leave Bot open. [Browser locators](book-bot.md#verification)
* Consumer: the Free viewer. `viewer-search-open` precedes **Contents** and opens **Search this book**. Scope the **Search term** textbox, tabs, tab panels, and result buttons to this dialog. Search uses the active book's folder and filename together. [Viewer search](content-search.md#search-in-the-viewer)
* Consumers: the library PDF viewer and metadata adapters. `viewer-index-open` follows Contents and opens the non-modal **Index** dialog. Scope keyword inputs and page buttons to the dialog. Each page button's accessible name gives the PDF and book page. Store printed pages with the mapping so repeated adjustments never alter the source numbers. [Book index API](api.md#book-index)
* The **Index sections** navigation landmark is named in the active language. Its buttons use the displayed initial as their accessible name. Each enabled button controls the region with the same name.
* PDFit must consume the exact `@pdfgpu/core` version recorded by the active
  release contract from the clean sibling `pdfgpu`
  source tree during the build and must
  not copy or alias `pdfgpu/src` into `packages/pdfit/src`.
* The PDFium WASM asset is supplied by the pdfgpu package's pinned
  `@embedpdf/pdfium` dependency (`2.15.1` since `@pdfgpu/core@0.1.10`); the viewer must not depend on a runtime
  CDN fetch.
* The source commit and tarball SHA-256 in `packages/pdfit/vendor/pdfgpu-build.json`
  must match the installed `@pdfgpu/core` version before build or release.
* `release-contracts/pdfit/v<version>.json` is an immutable release record:
  PDFit `0.3.2` points to exactly `@pdfgpu/core@0.1.9`, source commit
  `249af2298cde015b42383494266943135990558c`, and the recorded artifact digest. A later PDFit release adds a new contract file;
  it never edits the previous one.
* Consumer: `PdfGpuViewer` bookmark adapter. Invariants: bookmark rectangles
  are absolute PDF points at rest, PDFGPU projects only visible pages, and the
  viewer overlay is outside the core-owned viewport DOM.
* Consumer: bookmark library, viewer bookmark bar, and page overlay mutation
actions. Invariants: a completed create, edit (including comment/border/fill color),
or deletion updates its local model and publishes `bookmark.change` with the exact
`(folder, filename, kind)` target; deletion also removes the PostgreSQL row and JPEG asset.
* Consumer: an open service or viewer window while another window mutates bookmarks.
Invariants: subscribers only reload their matching book from the bookmark API after the
same-origin signal; they never treat a cross-window event payload as bookmark truth.
* Consumer: future cross-window features. Invariants: they publish a serializable payload through
`front/model/windowSync.ts`, route by a stable topic, validate their own payload at the topic
boundary, and register only the lambda that owns the affected model/API reload. They must not add
feature-specific transport listeners or duplicate `BroadcastChannel`/`localStorage` plumbing.

* Release `0.4.0` adds `release-contracts/pdfit/v0.4.0.json`; it keeps the exact
  `@pdfgpu/core@0.1.9` source commit and digest from the previous contract.
* Release `0.4.1` adds `release-contracts/pdfit/v0.4.1.json`; it keeps the same
  pinned PDFGPU package, source commit, and artifact digest.
* Release `0.4.2` adds `release-contracts/pdfit/v0.4.2.json`; it keeps the same
pinned PDFGPU package, source commit, and artifact digest.
* Release `0.4.3` adds `release-contracts/pdfit/v0.4.3.json`; it keeps the same
  pinned PDFGPU package, source commit, and artifact digest.
* Release `0.4.4` adds `release-contracts/pdfit/v0.4.4.json`; it keeps the same
  pinned PDFGPU package, source commit, and artifact digest.
* Release `0.4.5` adds `release-contracts/pdfit/v0.4.5.json`; it keeps the
  `@pdfgpu/core@0.1.9-pdfit.1` package, source commit, and artifact digest of
  the updated `v0.4.4` contract.
* Release `0.4.6` adds `release-contracts/pdfit/v0.4.6.json`; it keeps the same
  `@pdfgpu/core@0.1.9-pdfit.1` package, source commit, and artifact digest.
* PDFit `0.4.7` pins core `0.1.11`. PDFit `0.4.8` pins `@pdfgpu/core@0.1.12` for page color adjustments. The exact source commit and artifact digest are in [`release-contracts/pdfit/v0.4.8.json`](../../../release-contracts/pdfit/v0.4.8.json). Since core `0.1.10`, PDFium keeps `FPDF_REVERSE_BYTE_ORDER` and the conversion fills alpha.
* PDFit `0.4.9` pins `@pdfgpu/core@0.1.12-pdfit.1` for [progressive rendering](internals.md#webgpu-viewer-contract). The shared GPU adapter is used by Free and Pro. The [release contract](../../../release-contracts/pdfit/v0.4.9.json) pins the source commit and artifact digest.
* [Viewer color adjustments](../src/front/components/ViewerToolbar/ImageAdjustmentPopover.tsx) use one [session model](../src/front/viewer/sessionModel.ts) for both renderers. WebGPU changes tile RGB once through the core controller. PDF.js and PDFGPU Canvas 2D use the [display filter](../src/front/components/PageColorFilter.tsx). The stored `viewer_state.inverted` flag stays compatible with earlier clients. The other controls are session-only, and the original rasters remain available to clip capture.
* Consumer: `PdfGpuViewer` window key listener. Invariant: since `@pdfgpu/core@0.1.10`
  the core binds the paging keys on its focused viewport and calls `preventDefault`
  when it navigates; PDFit's window listener ignores events that are already
  `defaultPrevented` (and modifier/editable-target keys), so one key press moves one
  page or row.
* Consumer: both viewers' two-page layout. Invariant: spread pairing is a reader choice,
  `paired` (1,2),(3,4)... (default, the pre-0.4.7 PDF.js behaviour) or `alone`
  (1),(2,3),(4,5)..., stored per browser in `localStorage` key
  `pdfit.viewer.spreadCover` and shared by both viewers. Row rules come from
  `@pdfgpu/core` (`normalizeViewerPage(page, count, 'double', pairing)` and the shared
  reducer's `pairing` state, `spreadPairing` / `setSpreadPairing` on the GPU controller);
  `front/viewer/spreadPairing.ts` only derives the visible row, the last row and the
  switch-back memory from them. In `paired`, the core ignores `spreadPlacement`.
* AI automatic tagging sends only the title derived from the filename, the fixed bookstore taxonomy, and existing tag names. Model output is untrusted and restricted to one to three shared taxonomy values. Titles, authors, proper nouns, and arbitrary title tokens must never become generated categories.
* Folder-wide automatic tagging classifies up to three books concurrently by default. Free uses the default LLM concurrency. Successful classifications are persisted as each book finishes. It reports classifier failures without discarding successful results. Empty remote-AI configuration falls back to the deterministic shared title classifier; partially configured remote credentials fail at startup.

## Page scrollbar

[PageScrollbar](../src/front/components/PdfGpuViewer/PageScrollbar.tsx#L72) exposes the localized **Page scrollbar** role and points `aria-controls` to the PDF viewport. The viewport reserves 8px. The track expands inward on hover without changing the fit. For local books, the 2px scan lane shows the latest stage for each page, from OCR through script preparation to audio generation. Use `data-page-scrollbar-track` and `data-scrollbar-lane` to inspect marks and geometry.

## Clip mutation IDs

The viewer and clip library support LAN HTTP. Generate browser-side UUID v4 values
with [createBrowserUuid](../src/front/browserUuid.ts#createBrowserUuid), which uses
Web Crypto `getRandomValues` in both HTTP and HTTPS contexts. The
[optimistic clip create](../src/front/model/optimisticBookmarks.ts#createBookmarkOptimistically)
reuses its operation ID for retries, the API payload, and the metadata outbox.
