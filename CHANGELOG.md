# Changelog

## [Unreleased]

- The library screen has its own assistant, **사서** (librarian), separate from Bot in the reader. Ask it to organize books, folders, tags and tag folders, to check the shelf for untagged or duplicate books, or to compare what several of your books say about a topic, with links to the pages. It shows a list and waits for your approval before changing several books or deleting anything.
- Drag tags inside a tag folder to put them in your own order.
- When Bot cannot reach the model, it says why in Korean: rate limit, credit, rejected key, missing model, timeout or a lost connection. Rate-limit and credit refusals include the provider's own message.
- Tell Neuron Robo what works: like or dislike a bubble, pick a reason, leave a note or dismiss it. Robo turns your reactions into a short list of instructions for its next lines and quizzes. You can read and edit that list, and the lines you write yourself apply to every bubble and quiz.
- Bot can operate Neuron Robo directly: ask it to rate a bubble or read what the robot keeps in mind.
- Robo's quizzes adjust to your answers in each book and ask a missed question once more in a new situation.
- Ask Bot to highlight a sentence, and it marks the text where it is printed.
- Bot reads a whole chapter or section in one step, starts with the text of the page you are on, and reads the page aloud when asked.
- Bot links far more table-of-contents entries to their pages. It skips the printed contents and chapter lists, follows the order of the outline, links chapter titles to their opening pages, and moves a section that pointed at a list page to its heading. Entries it cannot find are listed in Korean, and the language model then reads those pages.
- The viewer and library button for Bot is labelled **bot**.
- Deleting a book received through sharing no longer reports **HTTP 409** after it has already removed the book. Other requests made at the same moment no longer fail with it.
- Pages in the WebGPU viewer are drawn at the full resolution of high-DPI displays and follow browser zoom. This comes with PDFGPU 0.1.19.
- Viewer popups now behave the same way. Press a title bar to bring the popup to the front and drag it. Every popup has the same title bar, close button and resize corner, and Esc closes it, including the clip list. Comments and the clip list use the same title size as the others.
- Move the book search, clip list of a book, clip detail, clip text, page edit and study comic preview dialogs by their title bars.
- **Bot** in the viewer and library is now the agent that was called Bot2. The earlier Bot is gone. Its conversations stay in the database but the app no longer shows them, and search no longer lists them.
- Bot shows its answer as it writes, reopens the latest conversation of each book, links page citations, accepts pasted images, and lives in the same popup as the other viewer windows.
- Ask Bot to write a quiz about the page into Comments. It can also work the comment quizzes and filters, the Neuron Robo bubble, study comic windows, outline matching, page scrolling and the back button.
- When Bot changes clips or read-aloud text, the open reader reloads them.
- Save a Neuron Robo bubble to Comments with one button. The comment keeps the page and any quiz and shows a robot icon, and the bubble shows that you saved it.
- Deleting a folder now waits up to 75 seconds for a sleeping NAS disk, and the folder's trash button shows that it is working. A folder already removed from disk no longer stays in the list with an error.
- Write quizzes in comments: two to six choices, a correct answer and optional notes.

### Added

- 학습달력의 날짜별 상세보기에서 책의 표지나 제목을 누르면 뷰어가 열린다.

### Fixed

- 뷰어 Bot이 읽기 위치를 조회하거나 바꿀 때 뷰어가 실제로 쓰는 저장 값을 다룬다. 전에는 화면과 무관한 값을 읽고 써서, 바꿨다고 답해도 책은 그 쪽에서 열리지 않았다. 열어 둔 책은 화면도 함께 이동한다.
- 직접 고른 실물 표지의 이미지 파일이 서버에 없으면 표지 실패 대신 책의 첫 쪽을 보여 준다. 파일이 다시 생기면 고른 표지로 돌아온다.
- AI 서버 주소 제한을 없앴다. 모든 계정이 OpenRouter를 포함한 어떤 주소든 등록해 쓸 수 있고, `/chat/completions`까지 붙여 넣은 주소는 기본 주소로 저장한다.

## [0.7.0] - 2026-12-22

- Neuron Robo joins the viewer with reading suggestions, draggable controls, and a history for each book. When visible, it sends passages and recent ideas to your configured AI server.
- Start reading aloud from a sentence and see how much context the viewer Bot has used.
- Both `npm run deploy` and `npm run deploy:standalone` now start the same PDFit container on loopback port 15203 by default. The build and repository checks use only `apps/pdfit` and `packages/pdfit`.

## [0.6.1] - 2026-12-21

- **Read aloud** now shows when PDFit is preparing the script. The audio counter appears once the script is ready. While either button prepares the script, the other button cannot start a second request.

## [0.6.0] - 2026-12-17

### Library and sharing

- Share a book or a tag's books with another Free account by email. The inbox groups books by sender. Recipients keep their own reading data and lose access when the sender revokes the grant.
- Try OCR once per page when a new book enters the library. Retry failed pages from the queue.
- Keep the cover replacement button available while cover search is slow.

### Reading and editing

- Open saved OCR, contents and index data from PostgreSQL. Revalidate cached PDFs with ETags and reuse an open PDF for text extraction. Original PDFs and cover images stay on file storage.
- Limit viewer and library updates to the affected controls. Reuse cover paths and skip unchanged catalog and embedding work.
- Edit clips on the page and jump back from a clip card. Select **No fill** for a transparent background. The active editing tool controls which handles and gestures are available.
- Match printed contents to chapter and section headings while filtering repeated headers and references.

### Bot and study comics

- Choose MCP servers and tools per account. Search a book's OCR from the viewer Bot.
- Queue study comics by tag, review panels and speech balloons, and retry a failed section without replacing the published edition.

### Changes since the previous GitHub tag

The [changes since v0.4.8](https://github.com/hikaMaeng/PDFit/compare/v0.4.8...v0.6.0) also include account isolation, saved reading positions, PDF page edits, book indexes and startup previews. Earlier entries below cover the intermediate versions.

[Commit 2b044786](https://github.com/hikaMaeng/PDFit/commit/2b0447864ad752c6b5fb9f8fbcbb15dd48f88ea1) removed the browser scripts behind [#15](https://github.com/hikaMaeng/PDFit/issues/15) and [#16](https://github.com/hikaMaeng/PDFit/issues/16). Runtime checks now use Chrome Browser Use.

Open follow-ups cover the exported reading page [#13](https://github.com/hikaMaeng/PDFit/issues/13), narrow list rows [#14](https://github.com/hikaMaeng/PDFit/issues/14), tag reset [#17](https://github.com/hikaMaeng/PDFit/issues/17), unit test coverage [#18](https://github.com/hikaMaeng/PDFit/issues/18) and first-run installation [#19](https://github.com/hikaMaeng/PDFit/issues/19).

## [0.5.2] - 2026-12-11

- Show a preview of the opening page while the reader loads the PDF.

## [0.5.1] - 2026-12-10

- Store each account's PDF files under the book root configured for the installation. Move existing books and generated files there while keeping catalog and reading metadata in their account databases.

## [0.5.0] - 2026-12-10

- Sign in to PDFit Free with an email address and password. A remembered session opens the library directly.
- Manage your password, sign out, or delete your account from the first Settings tab.
- Store each account's library database, private PDFs, assets, and caches separately. Physical changes to a shared folder appear in every account with access.
- Move an existing standalone library into its installation owner's account while retaining the original database.

## [0.4.32] - 2026-12-03

- Open the library or tag index from the home page. Browse reading, clips, OCR, translation, search, and Bot features in separate tabs.
- See an example screen in every feature tab. Play short demonstrations of contents navigation and Drive folder registration.
- Build a table of contents and add PDF page links using saved OCR.
- Publish one standalone port on localhost for direct access and the local reverse proxy.

## [0.4.31] - 2026-11-30

- Follow Bot tool calls as they run. Expand the tool list to see the saved results after the answer.
- Use Bot to read page OCR, clips, PDF file details, and YES24 book information. Review and apply page comments, outline changes, index edits, and OCR corrections from chat.
- Paste or attach images to a Bot message.
- Rotate, insert, replace, or delete pages in the PDF. Keep saved page references aligned after edits.
- Back off repeated OCR requests while the model is unavailable.

## [0.4.30] - 2026-11-29

- Search the open book from the viewer. Open the matching page, clip, comment, or saved Bot conversation.
- Jump to a letter or Korean initial in the book index. Large indexes render fewer rows at a time.
- Retry failed OCR pages individually without rescanning pages that already finished.

## [0.4.29] - 2026-11-29

- Show which step is running when building a table of contents. Keep entries available when page matching or saving fails.
- Build a table of contents from pasted OCR or text. Check the extracted entries and page links before saving.
- Search the book index from the viewer and jump to an entry's page.
- Group OCR and Scan together in the viewer toolbar.
- Replace book covers with pasted or uploaded images.
- Share the source file check across each batch of OCR pages.

## [0.4.28] - 2026-11-29

- Keep annotations and clips aligned while scrolling, panning, or resizing. Show the annotations on both pages of a spread.
- Mount only nearby books in large libraries. A damaged server thumbnail stops after one automatic retry and offers a manual retry.
- Use indexed folder reads and write only changed rows when the browser refreshes library metadata.
- Batch PDF tile completions and limit recovery attempts when a GPU device is repeatedly lost.

## [0.4.27] - 2026-11-28

- Start mouse text selection up to six pixels beside PDF or OCR text.
- Give Book Bot and automatic tagging priority over background scans. Feed scan pages into the queue as slots open, show queue wait separately from model execution, and start request deadlines at dispatch.
- Search OCR and comments by meaning. Book Bot retrieves evidence from the open book and answers the original question.

## [0.4.26] - 2026-11-27

- Select and copy text directly on the page. The viewer uses embedded PDF text or reads scanned Korean and English pages in the browser.
- Preserve Korean word spacing and join wrapped lines when copying scanned prose.
- Let Book Bot choose which pages to load before answering and use the model's token budget before reducing the book evidence.

## [0.4.25] - 2026-11-27

- Open **Background** in the WebGPU viewer toolbar to choose from 20 colors for the space around and between pages. Dark gray is the default. PDFit remembers the selected color in the browser.
- Keep the paper opaque at the corners of deskewed pages.

## [0.4.24] - 2026-11-27

- Toggle Deskew in the viewer toolbar to correct scanned pages in the open document. New documents open with Deskew off.
- Use WebGPU for PDF viewing and show a browser or connection error when it is unavailable.

## [0.4.23] - 2026-11-27

- Restore the GPU viewer's reading position as soon as the page layout is available, so finishing the load cannot shift an in-progress clip.

## [0.4.22] - 2026-11-27

- Keep Contents open while navigating. Assign the current PDF page to a Contents entry and see its saved destination in the same popup.

## [0.4.21] - 2026-11-27

- Level mildly skewed scans in the GPU viewer and keep annotations and clips aligned with the corrected pages.

## [0.4.20] - 2026-11-27

- Add reference pages to book comments and filter the viewer's comments by the current PDF page.
- Link the page OCR window to viewer navigation, align viewer popup close buttons, and compact the scan status dialog.

## [0.4.19] - 2026-11-27

- Move and resize Bot, Comments, page OCR, and Contents while reading. PDFit remembers each popup's size and position for each book.
- Jump to a Contents entry and immediately save the reading position with its page save button.
- Edit saved page OCR as Markdown and switch pages inside the same popup.
- Attach images to book comments and view them at the full width of the comment.
- Ask Bot about a book and follow page citations. PDFit queues requests to shared AI servers and shows their progress in the viewer.

## [0.4.18] - 2026-11-25

- Show the percentage of the whole PDF with saved OCR text beside the viewer's **Scan** button.
- Move and collapse the floating annotation tools, and reposition the clip list while reading.
- Render Markdown in book comments in the library and viewer.

## [0.4.17] - 2026-11-25

- Show book covers, favorites, rename, and tag icons in library list rows. Open comments, clips, cover replacement, move, and delete from the same row.
- Show comment counts on library books. The badge displays up to 9+ and its tooltip gives the exact count.
- Label automatic book classification **AI auto tagging**.

## [0.4.16] - 2026-11-25

- Open the viewer's OCR dialog on the current PDF page. Browse saved page text with the dialog arrows, and scan an unscanned page from the dialog.

## [0.4.15] - 2026-11-25

- Drag sidebar tags directly by their names. On touchscreens, press and hold a tag name to drag it into a folder.

## [0.4.14] - 2026-11-25

- Open the book's comments from either viewer toolbar and move the floating window while reading. The viewer and cover card share the same posts.

## [0.4.13] - 2026-11-25

- Open a book's comment board from its cover card. The responsive dialog shows five complete posts per page and scrolls the post area while keeping the page controls in view.
- Find automatic tags at the end of the cover's tag overlay. Use the three-dot menu to rename, move, or delete a PDF.
- Preserve comments, tags, clips, and reading state when renaming a PDF or moving it to another folder.
- Restore book and tag dragging on narrow and touch layouts.

## [0.4.12] - 2026-11-24

- Scan local PDFs in the background from a chosen page. The viewer shows pages in progress and which pages already have text saved.
- Configure OCR concurrency per AI server. PDFit shares that capacity across documents, skips pages already indexed, and saves completed OCR results one at a time.
- Use the viewer's annotation rail to capture, browse, and manage clips.
- Search document titles, contents, page OCR, clip OCR, and clip notes. Search results open the matching book, page, or clip.
- Edit and reorder tag folders, keep cover-tag drops visible, and index uploaded PDFs before refreshing library views.
- Edit tag names, colors, and icons, and keep the active library view in sync when a tag is removed.
- The home page introduces library organization, AI-assisted tagging, OCR and label translation. It links to the tools used in the library.

## [0.4.11] - 2026-11-23

- Yellow cover-card clip graphics display counts from 0 through 9 and 9+ for ten or more.
- Free backfills PostgreSQL book counts, updates them on clip changes, and includes them in book lists.

## [0.4.10] - 2026-11-23

- Open a book's clips from its cover card and sort them by date added or page.
- Edit clip memos below the capture and read recognized text in a separate dialog.
- The GPU viewer shows low-resolution previews first, renders visible detail after the page settles, and prefetches nearby pages in both directions.

## [0.4.8] - 2026-11-20

### Highlights

- The viewer toolbar uses compact English captions and includes OCR and Download.
- The **Image** panel provides inversion, brightness, contrast, saturation, and three presets. GPU rendering uses the `@pdfgpu/core` 0.1.12 shader.
- Readers can regenerate, edit, and delete the saved table of contents. Clip saving works over LAN HTTP.
- Tag folders accept wider drop targets and provide a folder picker. Book-level tag locks let readers keep working on other books during automatic classification.

### Added

- **Viewer table of contents**: a contents button in the viewer toolbar (beside the page
  navigation) opens a dialog listing the PDF's own outline (`/Outlines`), indented by level
  with each entry's page. Clicking an entry moves to that page; the current chapter is
  highlighted. A PDF without an outline, or one whose outline cannot be read, shows
  "Could not load the table of contents" (a read error offers Try again). Works in both the
  PDF.js and the PDFGPU engine.
- A table of contents that was read successfully is stored in the database
  (`book_outlines`, `GET`/`PUT /api/outlines/:folder/:filename`), and later opens answer from
  it without reading the PDF. It is used only while the book's size and modified time are
  unchanged, and is removed with the book (delete, move, folder removal). Failed lookups are
  never stored.

### Fixed

- PDF.js viewer: a page whose data request failed while paging (502 during a server
  restart, a dropped connection) stayed white until the document was reopened. PDF.js keeps
  a failed range as requested and never asks again, so the viewer now probes the server and
  reopens the document in place (1, 2, 4, then every 8 s), keeping the page, zoom and layout.
- Both viewers: wheel paging and wheel panning called `preventDefault` inside React's
  passive `onWheel`, which Chrome ignored with "Unable to preventDefault inside passive event
  listener invocation" on every tick. They now use non-passive native listeners.
- Large libraries froze the page: a folder, search result or tag page mounted every card in
  one commit, and because the cards were not effectively memoized each later commit redrew
  all of them. With 600 PDFs the page stopped for 3.8 s and then for 3.1, 2.8 and 1.9 s more.
  Lists now mount 24 items at a time from the top, between idle slots, and jump ahead when
  the end of the mounted run is scrolled into view; the tail shows how far it has come. Cover
  images load six at a time in list order. The worst frame gap while a 600-item library fills
  is 0.4 s, and the page keeps responding throughout.

### Changed

- Playwright 1.54.2 -> 1.65.0. Its installer called `fs.promises.rmdir(..., { recursive: true })`,
  which Node 26 removed, so `npx playwright install` failed after downloading the browser
  and no bundled browser could be installed for the browser tests.

- Automatic tags with an AI server: one run now applies 4 to 6 tags, the bookstore
  category first and then subject tags read from the YES24 description and table of
  contents, reusing the library's existing tag names. It used to apply the category
  only. The table of contents sent to the model grows from 2,000 to 6,000 characters.
  The folder route adds `assignedTags`.
- The Free app waits up to 600 s (was 300 s) for an automatic-tag reply from the Settings
  AI server, and asks it for `reasoning_effort: "low"`.
- A tag page's cards and rows show every tag of a book, including the page's own tag.
- **My clips**: the clip dialog has **Show text**, which opens the clip's OCR text in a pane
  beside the clip (selectable, copy, read again). A clip saved before OCR can be read from
  there. The text no longer sits inside the dialog's footer.
- OCR no longer trusts a damaged hidden OCR layer. A scanned book's invisible text
  (rendering mode 3) is scored for OCR errors; above 1.0 per 100 characters the vision
  model reads the area instead. A clip is sent as a fresh rendering of its area at up
  to 4x (about 1600 px) instead of its screen capture. Page results cached before this
  are not reused.
- A folder page orders its PDFs by Unicode code point of the filename (NFC), in the list
  and the cover view. It used to show the newest upload or change first.

### Fixed

- With an AI server configured, the cover view sent one display-name translation
  request per tag chip (2,767 for a 715-book folder, up to 2,669 at once), and Chrome
  refused the rest with `ERR_INSUFFICIENT_RESOURCES`, thumbnails included. Labels are
  now merged, sent 50 per request one request at a time, and skipped when already in
  the target language's script.

### Added

- **Real book covers** in the cover view: an image-search button under each local
  cover finds the book on YES24 and Open Library and replaces the rendered first page
  with the chosen cover; "Restore first page" undoes it. `GET/PUT/DELETE /api/covers`,
  `GET /api/covers/candidates`, `GET /api/covers/preview`.
- Automatic tag classification uses the first Settings AI server with an LLM model
  (Free app; `SERVICE_AI_*` still wins when set). The model judges from the matched
  public YES24 book's description, table of contents and genre path, and the genre
  rule decides when the model fails. `createYes24PublicBookLookup`,
  `TagSuggestionRuntimeOptions.resolveAiServer`.
- OCR on the server (local runtime). A saved clip bookmark is read in the background,
  from the PDF text layer inside the clip, or by the Settings vision model when the
  clip has no text layer. `BookmarkRecord.ocr`; `POST /api/bookmarks/:id/ocr` retries.
  `POST /api/ocr/page` reads one page the same way and caches the result per file
  state. A `page-text` task runs in the shared worker pool.
- **My clips** shows each clip's text, its source, copy and "Read again". The viewer
  header has "Read page text" for the page on screen (local files).

## [0.4.7] - 2026-11-12

PDFit 0.4.7 moves the viewer core to `@pdfgpu/core` 0.1.11 (PDFium 2.15.1, PDFium
rasterized in a pool of Web Workers, GPU device-loss recovery, visible-page and
spread-landing fixes, keyboard paging bound by the core, page-mode scrollbar sync,
selectable spread pairing) and lets the reader choose the two-page pairing in both
viewers.

### Added

- **표지 따로 보기** in the two-page layout of both viewers: the reader switches at any
  time between (1,2), (3,4), ... (default, as before in the PDF.js viewer) and the cover
  alone followed by (2,3), (4,5), ... The current page stays in view, switching straight
  back returns to the pages the reader left, and the choice is remembered in the
  browser (`localStorage` key `pdfit.viewer.spreadCover`). The GPU viewer uses the
  core's `spreadPairing` option, so it now also opens with (1,2) by default.

### Changed

- `@pdfgpu/core` is pinned to the upstream `0.1.11` release (tag `v0.1.11`, commit
  `d9ea8b1`) through `release-contracts/pdfit/v0.4.7.json`. The local
  `0.1.9-pdfit.1` colour patch is gone: 0.1.10 fixes the same red/blue swap upstream.
  An unpaired last page in the GPU two-page view now sits in the left column.
- The PDF.js viewer's previous/next buttons carry accessible names.

### Fixed

- PDF.js two-page view with 0.1.10: page moves were normalized by the core's
  cover-alone rule while the view drew (1,2) pairs, so (1,2) was followed by (2,3).
  Rows now come from the core's pairing-aware rules (0.1.11).
- GPU viewer: with the viewport focused, one PageDown moved two pages, because the core
  now handles paging keys itself and PDFit's window listener handled the same event
  again. PDFit skips events the core already consumed.
- GPU viewer: a page turned while previews were still loading snapped back to the saved
  page when loading finished. A turn made before the saved page is applied now wins.
- Display-name translation waits up to 300 s for a reply instead of aborting after 20 s,
  so a local reasoning model can answer.

- The cover card's info overlay always showed "Last page: —". It read the `reading_progress`
  record, which the viewer never writes, instead of the page the viewer saves in its viewer
  state (the value reopening a book restores). The overlay now reads the viewer state page.

- Opening the app from an address that carries HTTP Basic credentials (`https://user:pass@host/`)
  left the sidebar without folders and tags. The page keeps the credentials in
  `document.baseURI`, so every relative `fetch('/api/...')` resolved to a URL with credentials,
  which `fetch` rejects before sending anything. The service and viewer entries now declare the
  same address without credentials as the document base (`ensureCredentialFreeBase`); the
  browser keeps authenticating from its own HTTP auth cache. Addresses without credentials are
  unchanged.

## [0.4.6] - 2026-11-11

PDFit 0.4.6 adds book-title search (including Korean initials), an "Untagged" entry and a
tag "Index" page to the sidebar, server-rendered cover thumbnails on a shared background
task layer, and a redesigned cover card. It also fixes the viewer's first wheel after
reopening a book.

### Added

- A fixed search box under the sidebar header. Submitting opens `/search?q=`, a read-only
  results page (list or cover view). It searches book titles only (the filename without
  `.pdf`) as a case-insensitive substring with NFC normalization, and reads the metadata
  database instead of the file system: `GET /api/search/books?q=` queries the PostgreSQL
  `books` table, and the hosted runtime applies the same rules to its IndexedDB snapshot.
- Korean initial-consonant search: `books` gains a nullable `title_choseong` column
  (Hangul syllables replaced by their initial consonants, whitespace removed, the rest
  lowercased). `syncBooks` fills it on every write and `ensureSchema` backfills existing
  rows in batches; a query matches the title or the initials field.
- A tag "Index" page. An icon in the sidebar Tags header (next to the total) opens
  `/tag-index`, which shows every tag as a card of a Pinterest-style masonry layout:
  the tag name on top and, inside, the titles of all books with that tag in a small
  font. A title opens the book in the viewer; the card header opens the tag page. A book
  with several tags appears in each of those cards. Backed by `GET /api/tags/index`
  (one query for all tags and their books).
- An "Untagged" entry pinned at the top of the sidebar tag list. It shows how many
  documents have no tag at all and opens `/untagged`, which lists them like a tag page
  (a document leaves the list as soon as it gets a tag). Backed by
  `GET /api/tags/untagged-books` and `GET /api/tags/untagged-count`.
- Background task layer for the standalone server: a standard task envelope and script
  contract, a priority queue, a fixed pool of worker threads, and an hourly scheduler
  that recomputes and replaces the pending queue on every run
  (`PDFIT_TASK_INTERVAL_MINUTES`, `PDFIT_TASK_CONCURRENCY`). `GET /api/tasks/status`
  reports it. The layer lives in the shared package (`createPdfitTaskScheduler`), and
  the thumbnail render script accepts a local file or an authenticated HTTP range
  source, so a hosted runtime can register its own jobs on the same scheduler.
- `prepare` hook on task definitions for inputs that must be fresh at dispatch time,
  and `queued`/`failed`/`missing` answers on the remote thumbnail route, so remote
  libraries use the same server-cover contract as local ones.
- Server-rendered cover thumbnails as the first background job. Covers are stored under
  `/app/data/thumbnails` and re-rendered when a PDF's modification time or size changes.

### Changed

- The cover card is now a thumbnail with four equal-width action buttons directly under
  it. The title sits in a two-line translucent black band over the bottom of the
  thumbnail. Tags, last opened time, last page, and size show in a translucent overlay
  on hover, or from the circled `i` button at the thumbnail's top right on devices
  without hover.
- The sidebar lists tags in Unicode (UTF-16 code unit) order of their names instead of
  bookstore-category groups, and each tag row starts with a tag icon in the tag's color
  instead of a `#` character.
- The standalone server starts Node with fixed glibc malloc thresholds so memory used
  by background workers is returned after a batch.
- The standalone cover view shows server thumbnails and no longer renders PDFs in the
  browser. A cover that is not ready yet is queued ahead of the backlog when its card
  is on screen.
- The upper-left sidebar button (language and light/dark dialog) shows a globe and is named
  Language, so it no longer duplicates the Settings gear. The PGVector settings tab and its
  `/api/settings/pgvector` routes are removed because the image embeds PostgreSQL and nothing
  read the values; existing `app_settings` rows are left untouched.

### Fixed

- Reopening a book restored the saved page but left wheel and key navigation on page 1, so
  the first wheel moved 1→2 until a prev/next button was clicked. The PDF.js viewer now syncs
  that state on document open and resets it when the document changes.

### Commit summary since 0.4.5

- `a653f22`, `98fb31e` — shared background task layer and server-rendered covers, local and remote.
- `71fc6c2` — cover card with the title over the thumbnail.
- `2bac552`, `8e3d5de`, `ad81b9c` — Unicode tag order and tag icons in the sidebar.
- `1d857f6` — language globe, PGVector settings tab removed.
- `dca5199` — restored-page wheel fix.
- `e428a6d`, `12c41c0` — title search and initial-consonant search.
- `fb40fd1` — Untagged entry.
- `7fb4840`, `593b167` — tag Index page and its left-to-right, lowest-column placement.

## [0.4.5] - 2026-11-09

PDFit 0.4.5 adds the cover (image list) view to the standalone library, merges
the library, viewer, and tagging work published in `e38a163`, and repairs the
`npx pdfit` launcher for the new standalone runtime.

### Added

- Cover view for folder and tag pages: a list/cover toggle shows a card grid
  with each PDF's first page, tags, last-opened time, and size. Local libraries
  render covers in the browser with PDF.js range reads and keep them in Cache
  Storage; the choice of view is remembered per browser.
- Document information, PDF export/download (including iPad Safari), bulk and
  title-based automatic tagging, tag colors and groups, light themes, language
  switching, tablet page gestures, and Acrobat-compatible zoom (`e38a163`).
- `npm run deploy:standalone` to build and recreate only the standalone `pdfit`
  service.

### Changed

- The standalone app runs under the Compose profile `standalone` on port
  `15203` (`PDFIT_STANDALONE_PORT`). Port `15201` and `npm run deploy` now belong
  to the hosted service.
- `npx pdfit` deploys only the standalone service, binds the chosen folder as
  the library, detects a private LAN IPv4 address for the LAN port, opens port
  `15203`, and accepts `--no-open`.
- Compose reads `PDFIT_LAN_BIND_ADDRESS`, `PDFIT_BOOKS_SOURCE`, and
  `PDFIT_DATA_PATH`; defaults keep the NAS volume and the existing data folder.
- The release contract pins `@pdfgpu/core@0.1.9-pdfit.1`.

### Fixed

- A client that aborts a PDF read mid-stream (a closed tab or a cancelled cover
  render) no longer crashes the server with `ERR_HTTP_HEADERS_SENT`.
- `npm install <git url>` followed by `npx pdfit` works from an empty folder:
  the launcher installs build dependencies on first run, the shared package
  copies its i18n catalogs into `dist`, and `.env` creation skips invalid lines
  from `.env.example`.

### Commit summary since 0.4.4

- `e38a163` — viewer, library, tagging, and deployment tool update.
- `6f84c1b` — configurable standalone LAN bind and `deploy:standalone`.
- `ac0afd9` — launcher fix and aborted-read crash fix.
- `2d7a711`, `1083e5e`, `8469b69` — Git-URL install fixes.

## [0.4.4] - 2026-08-21

PDFit 0.4.4 improves viewer and library interaction feedback.

- Start PDF viewing with neither width fit nor height fit selected.
- Keep viewer headers and controls visible during reading interactions.
- Restrict PDF detail navigation and its pointer cursor to the filename only.
- Show tag dialogs immediately and apply tag changes optimistically with
  pending, success, failure, and rollback feedback.

## [0.4.3] - 2026-08-11

PDFit 0.4.3 makes bookmark synchronization bidirectional and establishes a
reusable cross-window message router.

### Added

- A single cross-window transport with message IDs, topic routing, and scoped
  subscriber lambdas for future synchronization features.

### Fixed

- Synchronize bookmark creation, comment/color edits, and deletion between the
  service and matching viewer windows through authoritative API reloads.

### Commit summary since 0.4.2

- `d8d0e40` — sync viewer bookmark changes across windows.
- `c842750` — add routed cross-window sync.

## [0.4.2] - 2026-08-11

PDFit 0.4.2 is a focused bookmark new-window navigation fix.

### Fixed

- Apply an explicit viewer `?page=` request after PDFGPU reaches its ready
  phase through the same page-navigation method used by viewer bookmark cards.
- Prevent a persisted scroll position from overriding an explicitly requested
  bookmark page after document loading completes.

### Commit summary since 0.4.1

- `ad3f469` — fix bookmark new-window page navigation.

## [0.4.1] - 2026-08-11

PDFit 0.4.1 is a focused viewer and bookmark-library usability update.

### Improved

- Keep bookmark-library cards aligned with a fixed 150 px image frame and
  three ordered information rows for title/page, creation time, and comment.
- Toggle the viewer toolbar by clicking the center cell of a 3×3 screen grid,
  while preserving bookmark-capture interactions and the Space shortcut.

### Commit summary since 0.4.0

- `96809d7` — fix the bookmark card three-row layout.
- `64cd071` — add the center-grid viewer toolbar toggle.

## [0.4.0] - 2026-08-11

PDFit 0.4.0 adds the complete visual bookmark workflow: capture a high-resolution
region from a page, preserve its absolute PDF coordinates, render it as a live
zoom/scroll/two-page overlay, and manage the saved capture from every viewer and
library surface.

### Highlight — visual bookmarks

- Drag a rectangle in the WebGPU viewer to capture the page region as a JPEG
  (90% quality) with book, page, absolute rectangle, border/fill colors,
  opacity, and comment metadata.
- Show bookmark overlays only for visible pages while PDFGPU recalculates their
  screen projection after zoom, scrolling, page changes, continuous scrolling,
  and two-page layout changes.
- Add recent and book-grouped bookmark galleries with original-capture preview,
  page navigation, color indicator, comment display, and editing.
- Delete from the library card, preview modal, viewer overlay, or viewer
  bookmark-bar card. Deletion removes both PostgreSQL metadata and the stored
  capture asset.
- Keep high-resolution capture non-blocking with a compact loading snackbar when
  detail rendering is not ready.

### Commit summary since 0.3.2

- `b741169` — interpolate the viewer loading gauge to its 100% display endpoint.
- `40c6513` — add preview-modal trash deletion and capture-file cleanup.
- `ea1b0f0` — add the bookmark library card trash action.
- `34dd640` — add viewer overlay and viewer bookmark-bar trash actions with
  alpha `0.4` controls and browser evidence.

### Installation and deployment

- Install the released launcher directly from GitHub with
  `npm install https://github.com/hikaMaeng/PDFit.git#v0.4.0`, then run
  `npx pdfit`.
- Source checkouts use `npm install`, `npm run build`, and the single
  `npm run deploy` Docker entrypoint.
- The release pins `@pdfgpu/core@0.1.9` and runs as one healthy Docker service
  on port `15201`.

## [0.3.0] - 2026-08-07

PDFit 0.3.0 consolidates the integrated PDF library, reader, metadata, and Docker runtime into a stable feature set.

### Added

- Custom colors for tags with ten built-in color choices.
- Instant tag color persistence in PostgreSQL.
- Synchronized tag colors across the sidebar icon, selected-tag highlight, tag-page header, PDF tag capsules, and tag-management dialog.
- Folder and tag navigation with book counts, drag-and-drop tagging, tag management, file moving, deletion, and refresh controls.

### Improved

- Integrated folder library and tag pages render the complete PDF list with responsive mobile behavior.
- First paint keeps heavy PDF viewer code off the initial critical path.
- PDFGPU/WebGPU viewer integration includes browser fallback, persisted reading state, scroll/view modes, inversion, and smoother loading progress.
- Explicit refresh keeps external-library indexing additive and preserves existing metadata.
- Unified Free/Pro application architecture, Settings surface, PostgreSQL metadata, pgvector, and Korean text-search runtime.

### Deployment

- One Docker Compose service on port `15201`.
- Release contract pins `@pdfgpu/core@0.1.5`.
- Verified with repository/build/release-contract checks and Docker health verification.
