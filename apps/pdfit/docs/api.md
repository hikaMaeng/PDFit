# API

## Browser routes

* `/` — library service UI
* `/settings?tab=api` — personal tokens and curl examples for the library API
* `/viewer` — dedicated PDF viewer UI
* `/tag-index` — tag "Index" page: one masonry card per tag listing its book titles
* `/tag-index?folder=<id>` shows only the selected [tag folder](../../../packages/pdfit/docs/usage.md#tag-folders).
* `/recent-books` — the sidebar's "Recently added" collection

## Library API for scripts

Sign in, open **Settings → API**, name the token and copy it before closing the panel.
**Test connection** lists folders without a session cookie. Each token lasts 90 days and
can read the catalog and change or delete PDFs in the issuing account. Revoking a token
blocks subsequent requests. It does not cancel a file operation already in the queue.

Set `PDFIT_TOKEN` in your environment. Replace the example host with your PDFit host.
Use HTTPS outside local development. Keep tokens out of URLs, logs and source files.

```sh
curl -H "Authorization: Bearer $PDFIT_TOKEN" https://pdfit.example/api/v1/folders
```

All paths below start with `/api/v1`. URL-encode each path parameter and query value.
For example, use `Books%2F2027` in a URL and `Books/2027` in JSON. Use the returned
folder name for the root. Send JSON with `Content-Type: application/json`.

| Method and path | Input and result |
| --- | --- |
| GET /folders | Folder list with names and PDF counts |
| POST /folders | `{"name":"Books"}` or `{"parent":"Books","name":"2027"}`. Returns the saved folder. |
| GET /folders/:folder/files | File names, sizes and modification times |
| POST /folders/:folder/files | Multipart field `files`, repeated for multiple PDFs. Returns the saved files. A matching name can replace a file. |
| PUT /covers/image | Query `folder`, `filename`, `source=upload`. Send JPEG, PNG or WebP bytes as `application/octet-stream` (8 MiB, 24 MP maximum). Returns the cover version. |
| DELETE /covers | Query `folder` and `filename`. Restores the first page and returns `removed`. |
| GET /tags/book/:folder/:filename | Tag names on this PDF |
| POST /tags/book/:folder/:filename | `{"tag":"read"}` adds one tag and keeps the rest. |
| DELETE /tags/book/:folder/:filename/:tag | Detaches one tag from this PDF. |
| PATCH /folders/files/rename | `{"folder":"Books","filename":"sample.pdf","newName":"guide.pdf"}`. Returns the updated file. |
| POST /folders/move | `{"fromFolder":"Books","toFolder":"Archive","filename":"guide.pdf"}`. Use an existing destination folder. |
| DELETE /folders/:folder/files/:filename | Deletes one PDF and its associated data. |

Uploads use the same catalog commit and registration triggers as browser uploads.
Rename, move and delete return after the database commit. A worker finishes the disk
operation. Check the current names before retrying a conflict (`409`). An expired,
revoked or missing credential returns `401`. Tokens cannot download files, delete
whole folders, change settings, issue tokens or control Google Drive.

The browser manages tokens at `/api/settings/api-tokens` with a signed-in session.
GET lists active names, IDs and dates. POST accepts `{"name":"scanner"}` and returns
`{info,token}` once. DELETE /:id revokes a token. The account database stores a digest
and metadata. The server validates the account signature and checks the digest and
expiry on every request.

## Server routes

* `/health` — runtime health
* `POST /api/book-sharing` accepts `{ kind: "book", folder, filename, recipient }` for one PDF. It returns `201` with `{ count: 1 }`. A tag request returns `400 INVALID_SHARE` before the server looks up the recipient or reads a file.
* `GET /api/book-sharing/outgoing?folder=…&filename=…` lists the signed-in sender’s grants for one book. Each entry in `grants` has a recipient `id`, `email` and `grantId`. The lookup follows the source when the sender moves or renames the book.
* `DELETE /api/book-sharing/grants/:id` lets the sender revoke one grant. The recipient can end the same grant with `DELETE /api/book-sharing/incoming/:id`. Both use the grant ID and return 204 on success or 404 if the account has no matching grant. Other direct recipients keep access.
* `/api/folders`, `/api/tags`, `/api/progress`, `/api/viewer-state`, `/api/events` — shared library APIs
* `POST /api/folders` takes `{ name, parent? }` and returns the new folder with its saved name and zero PDFs. Supply the name of an existing top-level folder as `parent` to create a subfolder. The server trims `name` and substitutes underscores for `? % * : | " < >`. It returns `400` for empty names, dot segments, path separators in `name`, control characters, or a parent below the top level. Once the directory exists, `GET /api/folders` includes it and `/api/events` emits `folders-changed`.
* A local subfolder's `name` is its relative `Parent/Child` path. URL-encode it as one parameter (`Parent%2FChild`) in folder and book routes. `GET /api/folders` sets `canCreateSubfolder` on eligible top-level folders and counts only PDFs stored directly in each folder. `PATCH /api/folders/:name` takes a leaf `newName` and keeps the folder in place under its parent. [Folder router](../../../packages/pdfit/src/server/routes/folders.ts#createFoldersRouter) · [Index depth](../../../packages/pdfit/src/server/services/watcher.ts#createWatcher)
* `DELETE /api/folders/:name` removes the directory, then its database records. It waits up to 75 seconds for a sleeping library disk and returns `503` with `code: "LIBRARY_OFFLINE"` if the disk still does not answer. If the directory is already gone and the library root is readable, the request clears the records and returns `200`, so a client can repeat it after a `503`. [Folder deletion](../../../packages/pdfit/src/server/services/filesystem.ts#createFilesystemService)
* `GET /api/folders/recent-books` returns up to 30 indexed book records with tags and ISO 8601 `registeredAt`, newest first. The [catalog query](../../../packages/pdfit/src/server/postgres/index.ts#listRecentBooks) breaks registration-time ties by folder and filename.
* `PATCH /api/folders/files/rename` and `/api/book-comments` — rename a PDF or manage its posts. [Shared API contract](../../../packages/pdfit/docs/api.md#book-file-actions-and-comments)
* `POST /api/folders/:name/files` receives multipart PDFs. Each completed file is moved into the library, and the upload succeeds after its records are committed to PostgreSQL. The response contains `name`, `size`, and `modifiedAt`. The commit emits `folders-changed` and `tags-changed` on `/api/events`. See [index commit and scan](../../../packages/pdfit/src/server/services/watcher.ts).
* `GET /api/folders/:name/files/:filename/page-edit` returns the current PDF revision. `PATCH` takes multipart `revision`, `page` (1-based), and `operation` (`left`, `right`, `replace`, `delete`, `insert-before`, or `insert-after`). Attach `image` for replacement or for inserting an image page. The server returns the new revision after replacing the PDF and committing page metadata. A stale revision returns `409`. See [page edit behavior](#page-edit-behavior).
* `DELETE /api/folders/:name/files/:filename`, `PATCH /api/folders/files/rename` and `POST /api/folders/move` commit the book change and a pending file operation in one PostgreSQL transaction. The response and `folders-changed`, `tags-changed` and `favorites-changed` events follow the commit. A PDF awaiting relocation can be read through its new URL while the old file or the staged file remains available. A repeated pending request reuses the same job. Conflicting requests, including uploads and folder changes on reserved paths, return `409`.
* The library worker applies pending operations on SMB. Restart, the normal task schedule, or a successful library refresh can pick up unfinished jobs. The scan and watcher skip pending paths, and `/api/tasks/status` reports the count and recent persisted failures under `details.libraryFileOperations`. A confirmed destination conflict restores the original database path when the original file is safe. If the worker confirms the source is a different regular file, it preserves that file and updates the index. Uncertain failures remain eligible for retry. See [library worker](../../../packages/pdfit/src/server/services/libraryFileOperation.worker.ts).
* `/api/tags/summary` — tag names with the number of books using each tag
* `GET /api/tags/index` — every tag with all of its books (`[{ name, color, books: [{ folder, filename }] }]`), for the sidebar "Index" page; `501` when the metadata store does not implement it
* `GET /api/tags/untagged-books`, `GET /api/tags/untagged-count` — books that have no tag at all (sidebar "Untagged"); `501` when the metadata store does not implement them
* `GET /api/favorites` (`[{ folder, filename }]`), `GET /api/favorites/books` (full records with tags), `PUT|DELETE /api/favorites/:folder/:filename` — favorite marks (sidebar "Favorites", the star on every card and row). Database only: a book that is not in `books` cannot be marked, and `PUT/DELETE` answer `{ ok, favorite }`. A change is announced as the `favorites-changed` event on `/api/events`; `501` when the metadata store does not implement favorites, and the UI then hides the star and the sidebar entry
* `GET /api/tag-folders` returns `[{ id, name, color, tags }]` in sidebar order. `POST /api/tag-folders` creates a folder from `{ name }` and returns `201`. Names are trimmed and normalized to NFC, up to 100 characters. Invalid names return `400` and duplicates return `409`.
* `PATCH /api/tag-folders/:id/details` accepts `{ name?, color? }`. Color accepts `#RRGGBB` or `null` for the theme default. A rename preserves the folder ID and tag memberships.
* `POST /api/tag-folders/:id/move` accepts `{ direction: "up" | "down", neighborId }`, swaps adjacent folders, and saves the order. Both ID-based routes return `204` on success, `400` for invalid input, and `404` for a missing folder. Edits return `409` for duplicate names, and moves return `409` when the expected neighbor has changed.
* `DELETE /api/tag-folders/:name` removes a folder and its memberships. `PUT|DELETE /api/tag-folders/:name/tags/:tag` changes membership. `PUT` returns `404` for an unknown folder or tag. A tag can belong to several folders. Folder deletion preserves the tags, and tag deletion removes all its memberships.
* Tag folder changes emit `tag-folders-changed` on `/api/events`. The shared router returns `501` when the relevant store operation is unsupported. [Routes](../../../packages/pdfit/src/server/routes/tagFolders.ts#createTagFoldersRouter) · [Protocol](../../../packages/pdfit/src/common/protocol/tagFolders/index.ts)
* `DELETE /api/tags/:tag` — removes a tag and its association from every book
* `GET /api/search/books?q=` — book title search against the metadata database (substring, titles only)
* `GET /api/search/content/:scope?q=` — indexed text for one scope (`outline`, `page-ocr`, `clip-ocr`, `clip-memo`). See the [search and index contract](../../../packages/pdfit/docs/content-search.md).
* [`/api/covers`](../../../packages/pdfit/docs/api.md#real-book-cover-endpoints-local-runtime) lists cover overrides. `GET /candidates?q=` finds covers and `GET /preview?url=` returns the preview. `PUT` applies a search result, `PUT /image` applies a pasted or uploaded image, and `DELETE` restores the first page.
* `POST /api/ocr/page` — text of one page: PDF text layer, else the Settings vision model on a rendering; cached per file state
* `GET /api/ocr/scan`, `POST /api/ocr/scan`, `POST /api/ocr/scan/cancel`, `GET /api/ocr/scan/pages` — [local document scan](../../../packages/pdfit/docs/api.md#document-scan)
* `GET /api/bookmarks/ids` returns the IDs visible in the library. The sidebar uses them to count clips and reconcile changes during the request. Only the clip list requests comments and OCR text.
* `POST /api/bookmarks/:id/ocr` — read a clip's text again; clips are read automatically after they are saved (contract in `packages/pdfit/docs/api.md`, "OCR")
* `/api/settings/ai-servers` — AI server CRUD. `ocrConcurrency` is an optional positive PostgreSQL integer on create or update. List responses include the configured value. Existing entries and creates that omit it use 1.
* `POST /api/settings/translations` translates texts explicitly submitted to the endpoint. It uses the default LLM and the deadline of its AI server.

AI server records accept `botContextTokens` on create and update. An integer from 16,384 to 2,097,152 sets the model context window for that record. `null` leaves it unset.

## Reader timing

Append `pdfitTiming=1` to the query string of a Free viewer URL in the active Chrome tab. Open the OCR or outline panel from the toolbar. The small `PDFitTiming` line reports the latest result. Reload without the flag to stop. Diagnostics contain no file names, SQL or page content.

`click` is the event timestamp in Unix milliseconds. The following fields are elapsed milliseconds from that click. `dispatch` records the capture listener. `fetch` records the start of the account fetch wrapper. `nativeFetch` records when Chrome starts the fetch. Chrome supplies `request`, `first` and `end` from Resource Timing. `headers` records the fetch promise resolution and `json` records JSON decoding. `dom` is the first observed result text. `paint` comes from Chrome Element Timing when available. `frame` records the second animation frame and is only a fallback estimate. Discard hidden-tab observations. When `beforeResponse` is true, the result reached the DOM before the click's GET finished decoding, or no new GET was needed. The network fields only cover requests started after that click. A missing `paint` means Chrome did not report a paint time.

The viewer reads saved OCR after the visible page settles for 220 ms. When the OCR panel reads a saved page, it also looks ahead by one page. It keeps up to three results in memory, keyed by folder, file, PDF revision and page. Opening a page always rechecks the server. OCR change events discard the affected page. Explicit refresh bypasses previews. Without a preview, the viewer sends the request immediately. It shows the checking message only if the first lookup is still pending after 80 ms. A response within that interval opens the panel with the result.

After the page count becomes available, the viewer checks stored outlines once. Only opening the panel can initiate the fallback to the PDF or bookstore. A stored empty list still means the reader deleted the outline. The viewer prepares up to 150 rows before opening and builds longer lists on demand.

Clicking the calendar or selecting the AI or MCP tab starts its GETs before the route renders. Each screen consumes its own request once. Direct links and refresh actions still request current data. The viewer bot receives the history and latest conversation ID in one response. Only the selected conversation requires a second request.

The owner comment list includes `discussion` with visibility and reply count. Expanding a thread loads its replies. Shared links still check access before returning content.

`GET /api/drive/published-comments?page=1&order=latest` returns `{page,total,items}` for the signed-in account. The Drive path lets the server check the browser's scoped cookie. Without the cookie, results include only local books and library comments. Both `latest` and `oldest` sort by publication time with a post ID tie-breaker. For older posts with a null `publishedAt`, the server uses `createdAt`. A page holds ten items. An out-of-range page falls back to the last page.

`DELETE /api/drive/published-comments/:postId` revokes the current link and deletes its replies and views in one transaction. To unpublish from the thread settings, include the current `postId` with `visibility: "off"`. A stale link cannot revoke a newer publication. The shared page sends `POST /api/posts/:postId` with `{"view":true}` once after rendering the post. The server rechecks access before incrementing the counter.

The diagnostic GET sends `X-Pdfit-Measure: 1`. The server sends durations on successful responses only. `app` includes `auth`, `scope` and `route`. `pg` is the sum of the individual metadata pool calls `q1`, `q2` and so on, including pool waits. These calls take place inside the route. Avoid counting them twice. Authentication uses its own database connection.

## Reader metadata

`PUT /api/viewer-state/:folder/:filename/indicators` accepts `{"visible":false}` to hide the slider icons and the colored bars on both controls. Send `true` to show them. The request updates only this book in the signed-in account. The viewer reads `showIndicators` with the saved position and defaults to `true` if the field or record is missing.

Drive uses `PUT /api/drive/mounts/:id/books/:fileId/indicators` with the same body. The position response includes the latest choice for the Google account and file across authorized mounts. Both routes return 204 on success and 400 for a non-boolean value.

`GET /api/folders` and `POST /api/folders/refresh` return the PostgreSQL catalog, including empty folders. Refresh also resubmits pending file operations. The account scheduler imports legacy folder names once. Changes made outside PDFit do not trigger catalog updates.

The [reader catalog](../../../packages/pdfit/src/server/postgres/readerCatalog.ts) stores page counts, OCR records, blank markers, speech scripts, audio availability and cover settings. OCR writes update the search index in the same transaction. The reader can use indexed text while the scheduler imports older OCR files. Rendering, recognition and the first request for an unknown page count can still read the PDF.

For a selected cover, the server builds the image path from the catalog version and image type. Only a pending move can require a lookup at the previous path. The scheduler removes obsolete audio files after the database drops their references.

Free caches the last YES24 table of contents lookup per book in PostgreSQL. A match lasts 24 hours and a missing result lasts one hour. A different ISBN, filename or PDF version causes another lookup. Temporary upstream errors are retried on the next request.

## PDF delivery

The viewer requests chunks from the library. For a whole file, a byte range or a download, [the server](../../../packages/pdfit/src/server/routes/servePdf.ts) streams from an open file handle. A plain HEAD request can use the catalog size. The server checks the requested revision before sending bytes. During a [queued rename](../../../packages/pdfit/src/server/services/libraryFileOperations.ts), the reader follows the file to its current path. A pending deletion returns `404`.

Local, shared and Drive PDF responses use `private, no-store`. The browser keeps the data it needs to render the open document. The service worker skips PDF requests.

### Browser cache policy

| Storage | Contents per account | When the reader uses it |
| --- | --- | --- |
| sessionStorage | 32 URL hashes and ETags | Repeat requests in one tab |
| localStorage | 128 URL hashes and ETags | New tabs and later visits |
| Service worker Cache Storage | 256 images up to 1 MiB each and 48 JSON responses up to 256 KiB each | After a matching 304 from the authenticated server |
| Private HTTP cache | Eligible GET and HEAD responses with validators | Browser revalidation, including when a worker cannot run |

The [worker](../public/pdfit-cache.js) checks the account and full request URL. It skips byte ranges, downloads, writes and explicit reloads. A missing body after a 304 triggers another fetch. Network failure or a rejected grant never authorizes a cached response. Signing out clears the account's hints and requests deletion of its Cache Storage entries. Session and settings responses stay outside this cache.

A previously served thumbnail can return 304 after the server checks its library row. Folder and cover changes clear the remembered tags. JSON lists still run their database queries before Express compares ETags.

## Page edit behavior

The viewer requests `Accept: application/x-ndjson` on the same multipart `PATCH`. Each line names the stage that just started, in order: `{"stage":"reading"}`, `{"stage":"editing"}`, `{"stage":"writing"}`, then `{"stage":"updating"}`. The dialog shows the stage number and elapsed time. Rotation starts immediately and uses the same progress dialog as insertion, deletion and replacement.

Only the final `{"revision":"…"}` confirms a save. After streaming starts, a failure ends the response with `{"code":"…"}` (including `conflict` for a stale revision). If the connection closes without a result, the viewer checks the revision again and never retries the edit automatically. Errors before streaming and requests without this Accept header keep the usual HTTP status codes and JSON responses.

| Operation | Saved data |
| --- | --- |
| Rotate | Keeps OCR results and corrections. Moves clip and graphic coordinates with the page. |
| Replace | Clears clips, graphics and OCR for the replaced page. Page-number references still lead to that position. |
| Insert | The new page starts without saved clips, graphics or OCR. References to existing pages follow the moved pages. |
| Delete | Removes the deleted page's clips, graphics and OCR. Links to the deleted page are disabled. Reading position falls back to the following or last page. |

Insertion and deletion adjust reading position, the table of contents, structured comment references and relative viewer links in Markdown. Absolute viewer links are adjusted for the host that saved the edit. Existing PDF page labels move with surviving pages. Bot citations to surviving pages follow those pages, and citations to deleted or replaced source text lose their navigation targets. Shifted OCR text is immediately available to text search. Semantic indexing refreshes shifted records in the background.

`/api/events` emits a `page-edited` event with the previous revision, new revision, and operation. Page-dependent writes from the viewer carry `X-Pdfit-Page-Revision`. Once a PDF has been edited, an omitted or stale revision returns `409` on these writes.

Linux can assign a different device number when it remounts an SMB library. On these mounts, PDFit identifies an edited PDF by its inode, size and nanosecond modification time. Older revisions still match if they used the current device number or a Linux device number from 0:1 through 0:255 and all three file attributes match. The next edit saves a mount-independent revision. A device change during publication still stops the write.

Before replacing the PDF, the server commits a pending edit record with the expected file hash. If the metadata transaction fails after replacing the file, the edit returns an error. Readers reject a pending revision. The scheduler retries pending edits and cleans up deleted clip images.

AI server records retain the legacy `requestTimeoutMinutes` field for compatibility. The model role settings control inference timeouts after migration. [Settings routes](../src/server/routes/settings.ts#createSettingsRouter)

The shared route factories are exported by `@pdfit/pdfit/server`; app-owned settings are wired in `src/server/index.ts`.

## 기본 AI 모델

### 서버와 모델 저장

설정의 **AI 서버** 탭에서 역할별로 기본 모델을 고른다. 선택은 즉시 반영된다. 동시 요청 수나 타임아웃을 바꿨다면 그 줄 오른쪽의 **저장**을 누른다.

서버를 추가할 때 이름, API 유형, URL을 입력한다. 헤더가 필요하면 **추가 헤더** 오른쪽의 +를 누른다. **공통 설정 저장**을 누르면 창이 열린 채로 모델 추가 버튼이 나타난다. 각 탭에서 모델을 추가하거나 연필 아이콘으로 편집한 뒤 해당 모델의 **저장**을 누른다. 탭을 옮겨도 작성 중인 내용은 남는다. 오른쪽 위 ×로 창을 닫으면 저장하지 않은 내용은 사라진다.

- LLM의 컨텍스트 크기를 처음 편집할 때는 기존 서버의 Bot 설정을 표시한다. 값을 지우면 16,384토큰으로 계산한다. 템퍼처는 0~2 사이에서 정하고 빈칸이면 작업별 기본값을 쓴다. 리즈닝을 켜면 `reasoning_effort`는 `medium`, 끄면 `none`이다. Bot은 입력을 구성할 때 리즈닝 예산만큼 컨텍스트를 비운다. 모델 요청에 출력 상한은 보내지 않는다.
- **낭독 대본 모델 (이미지 지원)**은 LLM 탭의 후보 중에서 고른다. `narration`에 모델을 지정하면 PDFit이 해당 서버로 페이지 전체의 JPEG를 보낸다. 직접 수정한 OCR은 수정한 문구도 보낸다. 선택을 해제하면 기본 LLM이 저장된 OCR에서 낭독할 문장을 고른다.
- 임베딩 탭은 현재 서재에서 사용 중인 테이블과 이전에 만든 테이블을 함께 보여 준다. `GET /api/settings/ai-models/embedding-tables`는 테이블 이름, 생성 당시 모델명, 벡터 차원, 유효한 HNSW 인덱스의 차원, 사용 여부를 반환한다. 차원을 확인할 수 없는 칸에는 `—`가 표시된다.
- OCR에는 템퍼처를, TTS에는 목소리 ID를 지정한다. 영상 길이는 초 단위로 저장한다. PDFit에는 아직 영상 생성 요청 기능이 없다.
- 이미지 생성 모델과 편집 모델의 품질은 따로 지정한다.

서버를 수정할 때 `PATCH /api/settings/ai-servers/:id`에 최신 `connectionVersion`을 `expectedVersion`으로 보낸다. 다른 창에서 먼저 저장했다면 서버가 409를 반환한다. 설정 창을 닫았다가 열어 최신 값을 확인한다.

### 기본값과 요청 대기열

`/api/settings/ai-servers`의 `llmCandidates`, `embeddingCandidates`, `mediaCandidates`에 서버별 후보를 저장한다. `GET /api/settings/ai-models/defaults`는 역할별 모델 선택값, 동시 요청 수(`concurrency`), 타임아웃(`timeoutMinutes`)을 반환한다. 역할은 `llm`, `narration`, `embedding`, `ocr`, `tts`, `image`다.

같은 주소에 `PATCH`로 `{ role, choice }` 또는 `{ role, concurrency?, timeoutMinutes? }`를 보낸다. 제한을 바꿀 때는 두 필드 중 하나 이상을 보낸다. 모델을 고르려면 `{ serverId, modelId }`, 해제하려면 `null`을 `choice`에 넣는다. 임베딩을 고르면 배열 요청과 테이블 준비를 확인한 뒤 선택값을 저장한다.

기본 임베딩 모델을 쓰는 중에도 **추가 헤더**를 바꾸고 **공통 설정 저장**을 누르면 기본값과 검색 데이터가 유지된다. Bearer 인증을 쓰는 서버의 `Authorization` 값은 `Bearer <전체 토큰>` 형식이다. 헤더가 바뀌면 현재 모델의 401·403 오류로 멈춘 작업을 다시 시도한다. 서버 URL이나 API 유형을 바꾸려면 먼저 AI 서버 탭 상단의 **기본 임베딩 모델**에서 **선택 안 함**이나 다른 모델을 고른다.

임베딩 탭의 등록 모델 목록에서 기본 모델의 휴지통을 누르면 **삭제하고 기본 설정 해제**가 나타난다. 확인하면 모델 등록과 기본 설정이 함께 사라진다. 서재의 검색 테이블은 남고, 기본 모델을 다시 고를 때까지 의미 검색은 멈춘다. 이때 서버 수정 요청의 `embeddingCandidates`에서 해당 모델을 빼고 `removeDefaultEmbeddingId`에 확인한 모델 ID를 보낸다. 기본 모델이나 서버 버전이 달라지면 409로 거절한다. 서버 자체나 다른 역할의 기본 모델을 삭제할 때는 먼저 해당 기본값을 해제한다.

동시 요청 수는 역할마다 1~2,147,483,647의 정수다. 값을 낮추면 실행 중인 호출이 끝나 자리가 날 때까지 새 호출이 기다린다. 타임아웃은 1~35,791분의 정수다. 저장 뒤 준비한 요청에 적용하며, 대기열에서 실행 자리를 얻은 시점부터 모델 응답이 끝날 때까지 잰다. 모델 선택을 바꿔도 그 역할의 수치는 이어진다. 임베딩의 동시 요청 수, 타임아웃, 요청당 텍스트 수를 바꿔도 기존 색인 테이블을 이어 쓴다.

동시 요청 수는 이전 설치의 LLM과 OCR에 기존 공용 대기열 상한을 옮기고, 이미 선택된 TTS는 3으로 이관한다. 낭독 대본은 동시 요청 16건과 타임아웃 20분으로 시작한다. 나머지 역할의 동시 요청 초깃값은 1이다. LLM·OCR·TTS·이미지의 타임아웃은 이관 시 선택된 서버의 값으로 시작하며, 모델이 없으면 20분이다. 임베딩 타임아웃은 1분으로 시작한다. [설정 라우터](../src/server/routes/settings.ts#createSettingsRouter) · [설정 이관](../src/server/services/settingsStore.ts#migrateDefaults)

`POST /api/search/semantic`은 `{ q, scope?, limit? }`를 받는다. `scope`는 `page-ocr`, `clip-ocr`, `clip-memo`, `book-comment` 중 하나이며 생략하면 모두 검색한다. `limit`은 1~50이다. 응답은 `status`와 `hits`를 담는다. 색인과 원격 호출 상태는 `/api/tasks/status`의 `details.embedding`에서 읽는다. [임베딩 검색과 원문 연결](../../../packages/pdfit/docs/content-search.md#의미-검색)

## Opening a book

The viewer reads the revision from the page-edit endpoint, then requests `GET /api/folders/:name/files/:filename/chunks/manifest?pageEditRevision=…`. A published book returns JSON. A book that needs preparation returns one `application/x-ndjson` stream. The server sends progress records, then the manifest or a terminal error with `status` and `code`. Blank lines keep the connection alive.

The stages are `queued`, `inspecting`, `splitting` and `publishing`. The last two include `completed` and `total` (chunks), `pages` (book length), and the inclusive one-based `start` and `end` pages. Readers joining a job receive its current stage. Closing a tab detaches that reader.

Once the manifest passes validation, the viewer requests `GET /api/folders/:name/files/:filename/chunks/:id?pageEditRevision=…&generation=…`. The viewer checks the generation and chunk ID before rendering. A conflict triggers a revision check. A missing revision, an unsupported PDF or a failed job prevents opening. Document export and outline extraction may still request the original. [Chunk routes](../../../packages/pdfit/src/server/pdf-chunks/router.ts)
