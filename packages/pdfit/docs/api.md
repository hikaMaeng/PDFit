# API

## Client Service

`createPdfitServiceApp(extension)` from `@pdfit/pdfit/client/service`

Extension fields:

* `appName`
* `appVersion`
* `extraRoutes`
* `extraSidebarItems`: `{ label, icon, path, placement? }` items. `placement:
  'primary'` renders a full-width navigation row above Bookmarks; omitted or
  `header` renders the existing compact header icon.
* `themeOptions`
* `serverThumbnails`: `true` on the local runtime. Covers of files without a
  `driveFileId` are then `<img>` elements pointing at the server thumbnail route, and
  the browser never renders those PDFs itself.

## Client Viewer

`createPdfitViewerApp(extension)` from `@pdfit/pdfit/client/viewer`

The viewer page uses the `PdfGpuViewer` adapter and the independently versioned
`@pdfgpu/core` package. PDFit exposes the existing viewer state callbacks and
falls back to the PDF.js viewer when the PDFium/WebGPU path cannot initialize.

The exact core artifact, source commit, and SHA-256 are recorded in
`packages/pdfit/vendor/pdfgpu-build.json`; the released package resolves its
PDFium WASM dependency through `@embedpdf/pdfium@2.14.0`.

The viewer header exposes direct PDF download through the existing same-origin
file route without rewriting the source. The confirmation dialog intentionally
offers no alternate Markdown or JSON data formats.

Extension fields:

* `appName`
* `appVersion`
* `basename`
* `themeOptions`

## Client Shared

`@pdfit/pdfit/client/shared`

Exports:

* `PdfitServiceExtension`
* `PdfitViewerExtension`
* `PdfitSidebarItem`
* `pdfitBaseTheme`

## Server

`createPdfitServer(options)`

Options:

* `metadataStore`
* `booksRoot`
* `staticDir`
* `logLabel`
* `extraRouters`
* `watcherEnabled`
* `serviceIndexFile`
* `viewerIndexFile`
* `viewerBasePath`

* `backgroundTasks`: local runtime only. `{ thumbnailRoot, intervalMs?, concurrency?,
  initialDelayMs?, cooldownMs?, autoStart? }` starts the periodic task scheduler
  (defaults: one hour, 2 workers, 30 s, 0 ms). Omit it to run without background work.

App-owned routers use the `extraRouters` option as `{ path, router }` mounts.

`@pdfit/pdfit/server` also exports the background-task building blocks for any
runtime: `createPdfitTaskScheduler`, `readPdfitTaskSchedulerEnvironment`,
`createTasksRouter`, `TaskScheduler`, `defineTask`, `DEFAULT_TASK_PRIORITY`,
`INTERACTIVE_TASK_PRIORITY`, the shared render script `THUMBNAIL_TASK_SCRIPT_URL` with
`THUMBNAIL_WIDTH`, `THUMBNAIL_JPEG_QUALITY`, `THUMBNAIL_FORMAT_VERSION`, and the types
`PdfitTaskSchedulerOptions`, `PeriodicTaskDefinition`, `PlannedTask`, `TaskEnvelope`,
`TaskScript`, `TaskOutcome`, `TaskSchedulerStatus`, `ThumbnailTaskPayload`,
`ThumbnailTaskSource`, `ThumbnailTaskResult`. See `internals.md`, "Background tasks".

The server bootstrap also accepts `commonRouters`, `configureApp`, and
`defaultMiddlewareEnabled` to configure
logging, health, static service/viewer entries, and API fallback.

`createPdfitMetadataRouterMounts(storeResolver, eventBus)` builds the canonical
progress, tags, viewer-state, bookmarks, and SSE routes. The resolver may
return an account-scoped `MetadataStore` for each request.

`parsePdfitByteRange` validates a single HTTP range for local files and Drive content.

## PostgreSQL

`createPostgresMetadataStore(pool)` initializes the shared metadata schema in the
embedded PostgreSQL/pgvector database for tags, reading progress, and viewer
state.

## Tag endpoints

The shared tags router in [`src/server/routes/tags.ts`](../src/server/routes/tags.ts) keeps `/api/tags` as the string-list compatibility endpoint. `GET /api/tags/summary` returns `{ name, color, bookCount }`. The Free store also returns a stable string `id` and an `icon` key. `DELETE /api/tags/:tag` removes the tag and its `book_tags` links through the database cascade.

`PATCH /api/tags/:id/details` requires `previousName` and one or more of `name`, `color`, `icon`. It returns the stored `{ name, color, icon }`. New names are trimmed, limited to 200 UTF-16 units, and compared using the same exact matching as manual tags. Colors are `#RRGGBB` and icon keys come from [`TAG_ICONS`](../src/shared/tagDetails.ts). It returns 400 for invalid input, 404 for a missing ID, 409 for an existing destination name, 412 when the original name changed, and 501 when the store does not implement tag editing. `PATCH /api/tags/:tag/color` still supports older callers.

`GET /api/tags/index` returns `TagIndexEntry[]` (`{ name, color, icon?, books: [{ folder, filename }] }`) for every tag that has at least one book, from the optional `MetadataStore.listTagIndex()` (answers `501` otherwise). The PostgreSQL implementation reads tags, `book_tags` and `books` in one query with the same rule as `listBooksByTag` (a link whose `books` row is gone is not counted), so a card's book count equals the sidebar `bookCount` and the `GET /api/tags/:tag/books` length. It is a single segment on purpose: a real tag named `index` is still read through `GET /api/tags/:tag/books`.

`GET /api/tags/untagged-books` returns the books with no `book_tags` row (`TaggedBookRecord[]`, `tags: []`) and `GET /api/tags/untagged-count` returns `{ count }`; both come from the optional `MetadataStore.listUntaggedBooks()` / `countUntaggedBooks()` and answer `501` for stores that do not implement them. The paths are single segments on purpose: a real tag named `untagged-books` is still read through `GET /api/tags/:tag/books`.

`POST /api/tags/book/:folder/:filename/auto` derives the book title from the PDF filename, selects one bookstore category plus up to five subject tags (4 to 6 with an AI server; one category from the rule-based classifiers), persists only new normalized tags, and returns `title`, `suggestedTags` (category first), `addedTags` and `removedTags` (old controlled categories). A configured OpenAI-compatible endpoint supplies the tags; its first tag must come from the shared bookstore taxonomy, and subject tags reuse matching library tag names. Without one, the shared zero-configuration category classifier is used for automatic tags.

`POST /api/tags/folder/:folder/auto` accepts 1-500 `{ filename, driveFileId? }` book references, classifies them concurrently (using the default LLM limit in Free), and persists all successful tag relations through one metadata batch when the storage adapter supports it. The response includes processed/failed counts, the total number of added tags, per-book results (`assignedTag` is the category, `assignedTags` every applied tag, category first), and per-book classifier errors.

## Title search endpoint

`GET /api/search/books?q=<text>[&limit=<n>]` ([`src/server/routes/search.ts`](../src/server/routes/search.ts)) searches book titles in the metadata database, not the file system. The `books` table is the one `syncBooks` keeps in step with the library, so a PDF that is not indexed yet is not found until the next refresh.

* Scope: the title only, i.e. the filename without `.pdf`. Folder names and tags are not searched.
* Match: one substring of the trimmed query, case-insensitive. Both sides are normalized to NFC so a macOS-style NFD filename matches an NFC query. The query is compared with `position()`, so `%` and `_` are literal characters.
* Initials: `books.title_choseong` holds the title with every Hangul syllable replaced by its initial consonant, whitespace removed and the rest lowercased (`이것이 자바다.pdf` → `ㅇㄱㅇㅈㅂㄷ`, `Do it!SQL 입문.pdf` → `doit!sqlㅇㅁ`). A book matches when the query is a substring of the title **or** of this field. The query is compared with that field after lowercasing and removing whitespace but without converting syllables, so `ㅈㅂ` finds `자바` and `정보`, while `자바` does not match `정보`.
* `q` is required and at most 200 characters; otherwise `400`. A metadata store without `searchBooksByTitle` answers `501`.
* Response: `{ query, total, books }`. `books` are `{ folder, filename, size, modified_at, tags }` ordered by filename then folder and capped at `limit` (default 500, at most 2000); `total` is the uncapped match count.

`title_choseong` is derived by `titleChoseong()` in [`src/shared/choseong.ts`](../src/shared/choseong.ts). Every write to `books` goes through `PostgresMetadataStore.syncBooks` (folder refresh, file add/upload, watcher), which computes it for each row and rewrites it on conflict, so it cannot drift from `filename`. The column is nullable: `ensureSchema()` adds it (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) and then `backfillTitleChoseong()` fills every row where it is `NULL` in batches of 1000, which covers existing records and rows that `ensureSchema` seeds from `book_tags`. A new writer to `books` must set the field too.

`front/api/search.ts` queries the PostgreSQL-backed title search route.

`GET /api/search/content/:scope?q=&limit=` queries a single scope described in [Content search and indexes](content-search.md). It accepts the same query length as title search, with an optional integer limit from 1 to 100. The response contains `hits` (id, folder, filename, nullable 1-based page and snippet) and `hasMore`. Invalid input returns `400`; a store without a content index returns `501`. Responses use `Cache-Control: no-store`.

## Table of contents endpoints

[Auto-generate](auto-outline.md) searches PDF text and cached OCR for headings. The preview stays in the viewer until the reader saves it. For a stored outline, the viewer sends the original entries as `expectedEntries` in the `PUT` body. A mismatch returns `412`. A deleted outline uses `[]` for the comparison. A book without a stored outline uses `If-None-Match: *`.

[`/api/outlines/:folder/:filename[?driveFileId=]`](../src/server/routes/outlines.ts#createOutlinesRouter) keeps embedded or edited outlines. The wire types and validation are in [`src/common/protocol/outlines/index.ts`](../src/common/protocol/outlines/index.ts).

* `BookOutlineEntry` has `key`, `title`, `depth` and `page`. Keys are unique within the outline. Depth starts at 0. Pages start at 1 and can be `null` for entries without a destination. The limits are 5000 rows, 32 levels and 1000 UTF-16 units per title.
* `GET` returns `{ entries }`, including `[]` after deletion. It returns `404` when there is no current saved outline.
* `PUT` replaces the outline and returns `{ ok: true }`. Empty or invalid entries return `400`. `PUT` with `If-None-Match: *` initializes the stored outline and returns `412` when a current copy or deletion already exists.
* **Reset table of contents** confirms the action and calls `DELETE`, which records an empty outline and returns `204`. The marker prevents automatic restoration when opening the dialog.
* Stores without the corresponding optional metadata method return `501`. If `GET` returns `501`, the viewer reads the PDF and hides the persistent edit and delete controls.
* `GET /api/outlines/:folder/:filename/yes24[?isbn=]` returns `{ title, contents }` with one entry per line. It uses the official YES24 public catalog, requires an exact ISBN when supplied or an exact title match, and returns `404` for an unmatched book or an absent listing and `502` for a lookup failure.

PostgreSQL table `book_outlines` (created by `ensureSchema()`): key `(folder, filename)`, one row per book, `entries JSONB`, and `source_size` / `source_modified_at` copied from the book's `books` row when stored. `getBookOutline` returns the row only while those two still equal the `books` row (`IS NOT DISTINCT FROM`), so a replaced PDF is read again and its next successful read overwrites the row. `purgeFile` and `purgeFolder` delete the rows; the folders router's move calls `purgeFile` on the old location. The route is mounted by `createPdfitMetadataRouterMounts`.

[`readPdfOutline`](../src/common/outlines/pdfOutline.ts#readPdfOutline) prefers navigable embedded bookmarks. [`parseOutlineText`](../src/common/outlines/bookstoreOutline.ts#parseOutlineText) uses the same rules for YES24 listings and pasted text. [`matchOutlineText`](../src/common/outlines/bookstoreOutline.ts#matchOutlineText) uses PDF page labels, repeated printed-page offsets, and body headings. It checks up to 600 pages plus ISBN candidate pages. Unverified destinations are `null`. PDFGPU opens the PDF through [`readPdfOutlineFromUrl`](../src/front/viewer/readPdfOutlineFromUrl.ts#readPdfOutlineFromUrl). Bot opens it in the [PDF text worker](../src/server/ocr/pdfPageTextTask.worker.ts#readOutline).

[`OutlineModel`](../src/front/viewer/outlineModel.ts#OutlineModel) owns dialog operations for both engines. [`loadOutlineWithStorage`](../src/front/viewer/storedOutline.ts#loadOutlineWithStorage) initializes an outline that has at least one destination and reads back current storage on `412`. PostgreSQL treats automatically generated sequences of numeric top-level placeholders as missing. Existing copies with unknown provenance are kept until explicit regeneration. Normal `PUT` writes record a manual edit, and an explicit regeneration sends `generated: true`.

Stored reads and automatic writes have a 5-second request limit. [PDF extraction](../src/front/viewer/storedOutline.ts#tryReadPdfOutline) has a 30-second budget shared with YES24 lookup and page matching. Its observer reports stage status and publishes entries before saving. A timeout marks the active step and keeps the latest entries, including any links resolved so far. PDFGPU destroys its temporary PDF.js task on abort. Title-only and interrupted results stay in the viewer unless the reader explicitly saves an edit.

[`OutlineModel.extract`](../src/front/viewer/outlineModel.ts#OutlineModel) parses pasted text in the browser. It skips the bookmark and YES24 lookups and uses the open PDF for page matching. The imported entries remain a draft until the reader saves them through the existing editor and outline endpoint. A reader-supplied offset fills unlinked numeric entries inside the PDF's page range.

[`PdfOutlineDialog`](../src/front/components/PdfViewer/PdfOutlineDialog.tsx) keeps the dialog open after navigation. Its **Set to current page** action passes the toolbar's page and the row key to [`OutlineModel.setEntryPage`](../src/front/viewer/outlineModel.ts#setEntryPage). The model updates the row only after the manual outline write succeeds.

The dialog keeps the outline list mounted when closed so the browser retains the scroll position and measured row heights during the viewer session.

## Book index

[`/api/book-index/:folder/:filename[?driveFileId=]`](../src/server/routes/bookIndex.ts#createBookIndexRouter) keeps the index for one library PDF. The [protocol](../src/common/protocol/book-index/index.ts#parseBookIndex) stores printed pages and the PDF page corresponding to printed page 1. The viewer computes each destination as `printedPage + firstPdfPage - 1`. It sends the structured index on save. OCR text is parsed in the browser.

* `GET` returns `{ stored: null }` before the first save or `{ stored: { index, revision } }` afterward.
* `PUT` accepts `{ index: { firstPdfPage, entries }, expectedRevision }` and returns the stored index and a new revision. Use `null` as the expected revision for the first save. Entries are `{ term, pages }` and an empty list clears the index. Invalid payloads return `400`. An outdated revision or missing book returns `409`. Stores without index persistence return `501`.
* The [PostgreSQL adapter](../src/server/postgres/bookIndex.ts#createPostgresBookIndex) compares the revision and updates the index in one write. Its foreign key follows file rekeys and removes rows when the book is deleted.
* **Reset index** confirms the action and saves `{ firstPdfPage: 1, entries: [] }` with the current revision. It clears any page breakpoints. The [popup](../src/front/components/book-index/BookIndexPopup.tsx#BookIndexPopup) remains open and displays the empty index.

## Book file actions and comments

- `PATCH /api/folders/files/rename` takes `{folder, filename, newName, driveFileId?}` and returns the renamed file metadata. It rejects invalid PDF names with `400` and existing destination names with `409`. The Free store relocates path-keyed metadata in one transaction. [Rename protocol](../src/common/protocol/file-rename/index.ts)
- `GET /api/book-comments?folder=…&filename=…&page=1` returns `{comments, page, total}` with up to five posts in descending creation order. Pass `referencePage` to count and paginate only posts referencing that PDF page. A request past the end returns the last page. Posts can include sorted `referencePages` and an ordered `images` array of `{id, name}`.
- `GET /api/book-comments/pages?folder=…&filename=…` returns the sorted, distinct PDF page numbers referenced by comments. Drive books use the same `driveFileId` query parameter as the comment list. The viewer uses this result for the scrollbar. [Comment route](../src/server/routes/bookComments.ts)
- `POST` and `PATCH` use the book query plus a UUID `id` and a JSON `{body, images?, referencePages?, quiz?}`. Use positive integer PDF page numbers in `referencePages`. The API sorts and deduplicates them. On edit, `[]` clears the references and omission preserves the saved values. A post requires text or an attachment. The body accepts up to 10,000 characters and preserves Markdown whitespace. Attach up to four PNG, JPEG, WebP or GIF images, each up to 3 MiB and 24 megapixels. Send a new image as `{id, name, mimeType, base64}`. On edit, `{id}` retains an existing image, `[]` removes all images, and omitting `images` leaves them in place.
- `quiz` is `{choices, correct, explanation?, feedback?}`: two to six distinct choices of up to 200 characters, a zero-based `correct` index, notes of up to 1,000 characters, and one `feedback` entry per choice (empty strings allowed). The body is the question and must not be blank. On edit, omission keeps the quiz and `null` removes it.
- `POST` also accepts `roboId`, the id of a [Neuron Robo](book-bot.md#saving-a-line-to-comments) message. The post then returns `source: "robo"`, and the message returns `commented: true` from the robot history.
- `GET /api/book-comments/image` uses the book, post `id`, and `imageId` query parameters. `DELETE /api/book-comments` uses the book and post ID and deletes its attachments. Posts follow the PDF through file rename and folder moves. [Comment protocol](../src/common/protocol/book-comments/index.ts)

## Bookmark endpoints

`GET /api/bookmarks` lists persisted clips for **My clips**. The viewer and book
card dialog use `GET /api/bookmarks/:folder/:filename`. Both return
`BookmarkRecord[]`. The detail editor sends `PATCH /api/bookmarks/:id` with
`comment` as a string or `null` to clear it. A memo update leaves the capture,
creation time, and OCR fields intact.

To move or resize a clip, send a separate PATCH with a single `capture`
object containing `pageIndex`, `previousRect`, `rect`, `imageMimeType` and
`imageBase64`. The viewer supplies the PDF revision when available. A stale
rectangle or deleted source page returns 409 in the local library. A successful
edit keeps the clip ID and comment, publishes a new image URL and clears the
old OCR. The OCR worker checks the image URL before writing the new result.
See [the bookmark routes](../src/server/api/bookmarks/index.ts#createBookmarksRouter).

Free folder files, title search, tagged, untagged and favorite book records
include `clipCount` and `clipCountRevision` from the book row. Clip creation
can return the new values in `bookClipCount`. Deletion preserves HTTP 204 and
sends the values in `X-PDFit-Clip-Count` and `X-PDFit-Clip-Count-Revision` when
the book is indexed. [Count storage](internals.md#book-clip-counts)

## Thumbnail and task endpoints (local runtime)

Mounted only when `backgroundTasks` is configured.

`GET /api/folders/:name/files/:filename/thumbnail[?v=<mtimeMs>-<size>]`

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `image/jpeg` | The cover. `Cache-Control: public, max-age=31536000, immutable` when `v` matched the stored thumbnail, `no-cache` otherwise |
| `202` | `{ "state": "queued" }` | Not rendered yet. The request queued it ahead of the periodic backlog; ask again later |
| `404` | `{ "state": "failed" }` | Rendering failed within the last 24 hours |
| `404` | `{ "state": "missing" }` | No such PDF in the library |

`v` is the file's modification time in whole milliseconds and its size, both taken
from the folder or tag listing. A hit by `v` does not touch the library volume.

A real-book cover the user chose (below) replaces the rendered page in this response.
The client then adds `c=<version>`: with `c` equal to the stored version the response
is `immutable`, without it `no-cache`. The type follows the stored image
(`image/jpeg`, `image/png` or `image/webp`).

The cover record lives in the database, the image on one installation's disk. When the
image is not there (another installation sharing the database stored it, or the file
was lost), the route answers as it would for a book without a chosen cover: `200` with
the rendered first page, or `202`/`404` as above. A stand-in page is always `no-cache`,
so the chosen cover returns as soon as its file does.

## Real-book cover endpoints (local runtime)

Mounted with the thumbnail routes (`backgroundTasks`). Images are stored under
`<thumbnailRoot>/covers` as `<sha1(folder NUL filename)>.<version>.<ext>` plus a
`<hash>.json` record. They do not depend on the PDF's modification stamp. Deleting or
moving the file through the folders API deletes or moves its cover.

| Method and path | Body or query | Result |
| --- | --- | --- |
| `GET /api/covers` | | `{ overrides: [{ folder, filename, version, source, title }] }` |
| `GET /api/covers/candidates` | `q` (1-200 chars), optional `source` (`YES24` or `Open Library`) | `{ candidates: [{ source, title, authors?, imageUrl, pageUrl, score }], failedSources }`, best `scoreBookTitleMatch` first |
| `GET /api/covers/preview` | `url` | The candidate image through the server |
| `PUT /api/covers` | `{ folder, filename, imageUrl, source, title, pageUrl? }` | Downloads and applies; `{ folder, filename, version, source, title }`; emits `covers-changed` (not `folders-changed`) |
| `PUT /api/covers/image` | Query: `folder`, `filename`, `source` (`clipboard` or `upload`), optional `title`. Body: `application/octet-stream` image bytes | Same response and event as `PUT /api/covers` |
| `DELETE /api/covers` | `folder`, `filename` | `{ removed }`; the rendered first page returns; emits `covers-changed` |

[`GET /api/covers/candidates`](../src/server/routes/covers.ts) cancels the external lookup when the client disconnects. A completed lookup still reports unavailable sources in `failedSources`. The [cover dialog](../src/front/components/RealCoverDialog.tsx) uses a separate request for each source and cancels any pending search when the user selects a candidate or closes the dialog.

The [local image route](../src/server/routes/covers.ts#createCoversRouter) validates JPEG, PNG and WebP by their bytes and decodes the image before saving. It accepts up to 8 MiB and 24 megapixels per image. An invalid image returns `400` and an oversized body returns `413`. The client sends the bytes when the reader chooses the card.

PDFit applies the image orientation and fits the cover within 180 × 240 px. It preserves
the aspect ratio and leaves smaller images at their native size. PNG input produces a
JPEG thumbnail with a white background. JPEG and WebP keep their formats.
The same limits apply to Drive covers. For bookstore images, PDFit resizes the preview
once and saves those bytes when the reader selects it.

Sources are the public YES24 book search (`image.yes24.com/goods/<id>/XL`) and Open
Library `search.json` (`covers.openlibrary.org/b/id/<id>-L.jpg`). A source that fails
is listed in `failedSources` and does not hide the other. Images are downloaded only
over HTTPS from `image.yes24.com`, `covers.openlibrary.org`, `archive.org` and
`*.us.archive.org`. Redirects are followed by hand and each hop is checked against the
same list. The body must be a JPEG, PNG or WebP by its leading bytes, between 1 KB and
8 MB. No AI model is involved: the user picks the candidate.

The dialog asks each site in its own request (`source=`): YES24 answers in about 0.3 s and
Open Library in seconds, so results show as each arrives instead of after the slowest.
Without `source` both sites are asked and the call waits for both.

`covers-changed` goes over `/api/events`. The sidebar answers it by reloading only
`GET /api/covers`; a cover change is not a library change, so folder and file lists are not
reloaded. In the browser a card subscribes with `coverStateKey(folder, filename)`, so a
replaced cover re-renders that one card; subscribing every card to one global revision
re-rendered all 715 cards of a library (about 3.7 s of frozen page).

`PUT` decides that the file exists from the metadata index (`hasFile`, wired to
`listBooksByFolder` in `createCommonRouters`), never from a synchronous disk read: an
unreachable library volume (SMB `Host is down`) must neither block the server nor turn
a known file into `404 File not found.` Only a file the index does not hold returns 404.
A previewed candidate image is staged by `coverImageCache` as a file under
`<thumbnailRoot>/covers-staging/<sha1(preview key + url)>.<jpg|webp>` (1 hour, 200 images, 128 MB,
oldest dropped first, pruned after each download and at start; concurrent previews share
one download). Applying a candidate reads the staged file instead of downloading again,
also after a restart. Without a staging directory the images are kept in memory instead.

## Neuron Robo

See the [reading companion API](book-bot.md#api).

## AI model requests

Open **Settings → Inference policy** (`/settings?tab=policy`) to set account-wide defaults. The server reads the account’s `inference-policy-v1` setting on each dispatch, including retries. GET and PUT `/api/settings/inference-policy` read and replace the [policy](../src/common/protocol/ai-model/policy.ts). Saving takes effect on the next request.

- A blank system prompt leaves the messages unchanged. Otherwise PDFit puts the prompt first, keeps an identical first system message, or replaces a previous shared prompt identified by its digest. Task instructions and saved chat history stay intact. OCR receives the prompt too.
- A manual temperature or reasoning setting overrides the task and model settings. Automatic mode keeps the values selected by the task and model.
- The [Korean preset](book-bot.md#korean-token-bias) uses the translation target, the requested language, or Hangul in the current chat question. OCR and image inspection skip this preset. A custom entry such as `{"my-model":{"123":-10}}` sets a token weight for that exact model across languages. Custom values take precedence over the preset. Use IDs from that model’s tokenizer.
- [sendInference](../src/server/services/inferencePolicy.ts) also handles image generation and editing, speech and embeddings. Media and embedding requests keep their own body formats. The diagnostic channel `pdfit.inference.policy` reports the request kind, prompt action, bias and token count without the input text.
- Run `npm run verify:llm-requests` when adding a provider. The build checks provider routes, SDK calls, serialized model payloads and server HTTP clients. The check covers statically identifiable calls. Review new HTTP clients and dynamic endpoints before adding an exception.

The shared [AI completion transport](../src/server/services/aiModelRequest.ts#streamAiCompletion) requests `stream: true` for Bot2 replies, Neuron Robo messages, visual OCR, display translation, and model-based tagging. It collects only answer content from SSE. The server validates the completed output before writing OCR or tags. Translation and the OCR and tagging APIs continue returning their structured results. Compatible providers that return a single JSON body still work. A stream without a completion marker or finish reason is treated as incomplete.

The [completion transport](../src/server/services/inferencePolicy.ts#completionBody) rejects requests that set an [output token limit](../src/server/services/llm-output-token-parameters.json) before contacting the model. The [source check](../scripts/check-llm-request-parameters.mjs) applies the same list in the official builds and `verify:repo`. The transport reads the complete answer and reasoning stream without a cumulative character limit.

Free gives each account's default LLM, OCR, embedding, TTS, and image role its own [request queue](../src/server/services/aiModelQueue.ts#AiModelQueue). Roles use their own limits even when the URL and model match. Bot2 and tagging take precedence over background LLM work. Explicit page OCR takes precedence over scans. Equal-priority requests start in enqueue order. A request holds its slot until its response body settles. [Default AI model settings](../../../apps/pdfit/docs/api.md#기본-ai-모델)

The [model deadline](../src/server/services/aiModelRequest.ts#streamAiCompletion) starts when a worker takes the request and covers response headers and the full body. Free passes the selected server's `requestTimeoutMinutes` to OCR, Bot2, display translation, and model-based tagging. Calls without a configured deadline get 20 minutes. The [Free transport](../../../apps/pdfit/src/server/services/aiModelFetch.ts#fetchAiModel) uses the request's abort signal for both headers and body.

With `Accept: application/vnd.pdfit.ai-progress+event-stream`, page OCR, automatic tagging and display translation emit SSE [progress frames](../src/common/protocol/ai-model/index.ts) on model queue wait and inference start. A terminal `result` includes the original JSON body and its HTTP status. Bulk tagging identifies the item by its zero-based index after deduplication. Requests that never reach a model and callers using the default response format receive JSON as before. Pending clip records expose `ocr.modelPhase`, and document scan jobs report `modelPages` keyed by 1-based PDF page.

## Page translation (local runtime)

The [translation router](../src/server/page-translation/router.ts#createPageTranslationRouter) mounts at `/api/page-translation` in Free. Requests identify a local book by `folder` and `filename`. Page numbers start at 1. The [wire protocol](../src/common/protocol/page-translation/index.ts) defines the language codes, input modes, and stream events.

| Request | Result |
| --- | --- |
| `GET /api/page-translation?folder&filename&page` | Book language preferences and the page’s saved translation or `null` |
| `PUT /api/page-translation/languages?folder&filename` | Updates one field, `source` or `target`, and returns the saved pair |
| `POST /api/page-translation` | Accepts the page, language pair, and `input` of mode `ocr` or `manual`. Manual input includes `text`. Returns SSE. |
| `PATCH /api/page-translation?folder&filename&page` | Saves `markdown` if `previousMarkdown` matches the stored result. Use `null` when the page has no result. Returns the saved translation. |

Result edits preserve the existing language pair and source. The first result written by hand uses the book’s selected language pair and stores `input: null`. The edit checks the PDF revision and returns HTTP 409 if the page changed, the saved result changed, or work on that page is in progress.

OCR mode reads the current saved OCR text on the server. The source limit is 32,000 UTF-16 code units. The [prompt](../src/server/page-translation/prompt.ts#pageTranslationMessages) receives the selected languages and source text. The router uses the Settings LLM, foreground model priority, and the shared model deadline. It emits queue progress and Markdown deltas, then either a `saved` or an `error` event. One request per book and page can run at a time. The `saved` event follows the PostgreSQL write. Interrupted completions preserve the previous result.

The [PostgreSQL adapter](../src/server/postgres/pageTranslation.ts#createPostgresPageTranslation) stores book language preferences and the latest successful translation per page. OCR cache changes leave both tables intact. PDF page edits shift adjacent translation rows and remove the translation for a deleted or replaced page. File moves cascade from the book row. See [viewer usage](../../../apps/pdfit/docs/usage.md#page-translation).

## OCR (local runtime)

Mounted with the thumbnail routes (`backgroundTasks`). Text is read in two steps:

1. **PDF text layer** (`source: "text-layer"`). A `page-text` task in the shared worker
   pool reads the page with PDF.js. For a clip, only items whose centre lies inside
   the clip rectangle count; the rectangle is the bookmark's `rect`, in PDF points with a
   top-left origin. Items become lines when the baseline moves by more than half their
   height or the item ends a line. A gap over 15% of the height becomes a space.
   The task also reports `textLayer`: `visible` (digital text) or `hidden` (the page
   draws its text invisibly, rendering mode 3: an OCR layer someone put over a scan).
   A hidden layer is checked for OCR damage (`server/ocr/textLayerQuality.ts`): runs of
   split Latin words ("pr i ntf"), CJK ideographs, stand-alone jamo, "댜", full-width
   marks, weighted per 100 characters; at or above `HIDDEN_LAYER_GARBLE_LIMIT` (1.0) the
   layer is `untrusted`. A visible layer is always trusted.
2. **Vision model** (`source: "vision"`), when step 1 found no non-blank character
   (scanned pages) or only an untrusted hidden layer. The same task renders the area
   from the PDF: 1600 px wide for a page or a clip, at most 4x the PDF size (a
   column-wide clip reaches about 1600 px; its screen capture is used only if no
   rendering exists). Without a vision server an untrusted layer's text is returned
   as `text-layer`. The model comes from `backgroundTasks.resolveVisionServer()`,
   called on every use. Free reads the default OCR candidate, headers, timeout,
   and the OCR role’s request queue from AI settings.

`GET /api/ocr/page?folder=…&filename=…&pageIndex=…` reads the saved result for
the current file stamp. Free reads the account catalog and falls back to its PostgreSQL search index. The OCR dialog uses this endpoint when it opens or follows a page change.
An index result returns `source: 'ocr-search-index'` and `pageCount: null`. The index does not store the recognition method or page count.
Saved results return `cached: true`. If both stores have no result, the endpoint returns `204`.
It sends `Cache-Control: no-store` so a later lookup sees a completed scan.
Lookups start no PDF or vision task and perform no writes.
See [the OCR route](../src/server/routes/ocr.ts).

`POST /api/ocr/page/text-layer` takes `{ folder, filename, pageIndex }`. The endpoint returns
a saved result when available. Otherwise, it reads the PDF text layer and saves
usable text as `text-layer`, with a revision and search index entry. If the page
has no usable text layer, it returns `204`. The worker extracts text without
rendering the page or calling a vision model.

`POST /api/ocr/page` `{ folder, filename, pageIndex }` (0-based) returns
`{ text, source, cached, pageIndex, pageCount, durationMs }`. `source: 'blank'` records an empty page or a vision result with no readable page text. Its `text` field is empty. `source: 'none'` means vision was required and no model was configured. Errors: `400` invalid
body or page out of range, `404` file not found, `502` task or model failure.
With `refreshEmpty: true`, **Run OCR** in the Translation tab reuses nonblank
saved text and confirmed blank pages. It reruns recognition for other empty results.
Free stores page metadata in PostgreSQL. File-backed adapters cache results in `<ocrCacheRoot>/<sha1(folder NUL filename)>.v2-<mtimeMs-size>.p<index>.json`

Saved text results also include a `revision` token. Send it with
`PUT /api/ocr/page` `{ folder, filename, pageIndex, revision, text }` to edit
an existing result. The response includes `edited: true` and the new revision.
The endpoint accepts up to 1,000,000 UTF-16 code units, including empty text.
It returns `409` when the base result changed and the requested text has not
already been saved. The [OCR service](../src/server/ocr/ocrService.ts#createOcrService)
stores the raw Markdown against the current PDF stamp and updates the search index.
Subsequent scans preserve the saved edit for that stamp.

To mark a page as having no OCR text, send `PUT /api/ocr/page` with
`{ folder, filename, pageIndex, revision, source: 'blank' }`. Use `revision: null`
for an unscanned page and the saved revision to replace a result. The response
contains `source: 'blank'`, `text: ''`, and `edited: true`. The server removes
any previous text from the search index and clears the cached speech script and
audio. Both document scans and OCR refresh reuse the saved blank status.

`DELETE /api/ocr/page` takes `{ folder, filename, pageIndex, revision }`. It clears
the saved OCR, search entry, script and speech audio for that page. A stale revision
returns `409`. Success and a retry after deletion return `204`.
(`v2`: results made before the hidden-layer check are not served and are deleted on the next save),
by default `ocr` beside `thumbnailRoot` (`/app/data/ocr`). Saving a result deletes that
file's results for older stamps. Results for deleted files are not collected. `none`
is not cached, so configuring a vision model applies to the next request. A waiting
request is re-planned by every periodic plan and gives up after 10 minutes.

For an explicit scan, the [front-end client](../src/front/api/ocr.ts) separates a failure the server reported from one
it never saw: a fetch that threw, or a `502`/`503`/`504` whose body is not this API's JSON,
is a gateway or a restarting runtime answering, and is retried after 1, 2, 4, 8 and 15
seconds (about 30 s in all) before `OcrUnreachableError` reaches the caller. A JSON error
from the runtime is not retried.

### Page summaries

Use the viewer’s PDF revision header for all four operations. The base path is
`/api/ocr/page/speech/summary`. Each request includes `folder`, `filename` and a
zero-based `pageIndex`.

| Method and path | Request and result |
| --- | --- |
| `POST /status` | Returns `{ missing, context, summary }`. Missing page numbers start at 1. This reads saved OCR only. |
| `POST` at the base path | Send `context` and `expected` (the current summary’s `scriptRevision`, or `null` for a new one). After an SSE `done` event, read `/status` again. An `error` event reports failure. |
| `PUT` at the base path | Add `text` to the same fields to edit an existing summary. Returns the updated status. |
| `POST /audio` | Send `revision` equal to `context`, `details: true`, `progress: true` and either `expectedScriptRevision` or `fromLine: { id, scriptRevision }`. The audio stream uses the stored sentences directly and omits the script event. |

The server checks the current page and each existing neighbor against the PDF page count.
A blank neighbor supplies empty context. A blank target cannot produce a summary.
The [prompt](../src/server/page-speech/summary.ts) receives the full OCR of each page.
The server checks the OCR and summary revisions again before committing the result to
`reader_ocr_pages.payload.summary`. A stale request returns `changed`.
The summary has its own sentence IDs and audio cache. Its text has no application word or
character quota. Streaming audio uses a per-sentence byte limit.

### Page read-aloud

`POST /api/ocr/page/speech` accepts `{ folder, filename, pageIndex, revision }`.
Use the zero-based page index and OCR revision returned by `GET /api/ocr/page`.
Include the PDF revision header when the viewer has one. The
[speech route](../src/server/page-speech/router.ts#createPageSpeechRouter)
reads saved OCR, then the default LLM selects text in source order.
PDFit removes captions, panel labels, parenthetical asides and table rows from
the narration input, then gives the LLM numbered sentence candidates. The model
returns an ordered ID array and may suggest spacing changes by ID. PDFit checks
the order and accepts a suggestion only if removing whitespace gives the original
character sequence. It saves the selected sentences alongside that OCR revision. An OCR edit or deletion
discards the old script. `POST /api/ocr/page/speech/script` accepts the same page
request and returns `{ sentences, scriptRevision, cached, lineIds, audioReady }`, preparing the script without synthesis.
The viewer sends `Accept: text/event-stream` to receive keep-alive comments every
15 seconds while it waits. The server sends a `script` event followed by `done`,
or an `error` event. Other clients still receive JSON. The viewer accepts a script
from a stream only after `done`. It reports `script_unavailable` for incomplete
streams or unrecognized gateway responses and preserves explicit server error codes.
`POST /api/ocr/page/speech/script/status` reads the same fields except `cached`
without preparing a script. `sentences` and `scriptRevision` are nullable when no script exists.
`lineIds` aligns with `sentences`. `audioReady` lists the line IDs cached for the configured voice.
`PUT /api/ocr/page/speech/script` takes the page request, `scriptRevision`, and one
of `lines: [{ id?, text }]`, `clearAudioId`, or the legacy `text` field. An unchanged
line keeps its ID and audio when it moves. A new or edited line gets a new ID.
`clearAudioId` clears the named line’s audio and leaves its text in the script.
`DELETE /api/ocr/page/speech/script` accepts the page request and `scriptRevision`.
It clears the script and its cached audio and returns the new revision with `sentences: null`.
These operations leave OCR text intact and reject stale page or script revisions.

If the LLM returns 401 or 403, the viewer receives `llm_access_denied`. A temporary connection
failure or unavailable model yields `llm_unavailable`. Both the script request and the audio
stream use these codes. Failed attempts leave the saved OCR and script unchanged.

The [audio cache](../src/server/page-speech/audioCache.ts#createPageSpeechAudioCache)
stores complete MP3s by line ID, endpoint, model and voice in the account's
`speech-audio` directory on Free. The app data mount persists across container recreation. On a cache hit, the
server streams the file without calling the synthesizer for that line.

The [synthesis code](../src/server/page-speech/synthesis.ts) uses the account's
TTS queue to limit concurrent requests. Audio leaves in sentence order.
The size limit applies to
the page, and an upstream failure cancels the other requests for that page.
The response is a `text/event-stream` with keep-alives during preparation.
For the Qwen3-TTS Base models, the first synthesis request on each page includes
`priority: "first_audio"`. Later sentences use the provider's normal queue.
The stream carries `audio` events with base64-encoded MP3 chunks and ends with
`done` or an `error` event. Send `details: true` to receive the validated `script`
before audio and a `chunk` marker after each complete synthesized sentence.
Add `progress: true` to receive `{ type: "progress", index, state }`, where
`index` is the zero-based script line and `state` is `requested`, `received`,
or `failed`. The server marks a line as received after finding a cache hit or
writing complete audio to disk, so these events can arrive out of script order. The ordered
`chunk` markers delimit audio in the viewer's MediaSource buffer.

If the reader starts playback during manual script preparation, the viewer waits
for that request and sends its `expectedScriptRevision` with `details: true`.
The server returns `changed` if the saved script has changed or disappeared.
It never generates a replacement for this request.

With `details: true`, send `fromLine: { id, scriptRevision }` to start at any saved line.
The server reuses the current voice's audio or synthesizes the selected line first.
A stale selection returns `changed`. The script and progress indices still cover the whole
page. The first audio belongs to the selected line. Only that line and the lines
after it produce audio and chunk markers. Earlier gaps receive cache updates at
background priority after the remaining lines finish. Each new selection cancels
the viewer's previous stream and lookahead. Chrome starts after one complete line.

The [viewer](../src/front/model/pageSpeech.ts) starts playback when the first
three sentences are buffered for **Read aloud**, or sooner if a shorter page is complete.
Browsers without MP3 MediaSource support wait for `done`. The viewer can
start loading the next page's audio while the current page plays.
The saved OCR limit is 12,000 UTF-16 code units. The selected text limit is
4,096 Unicode characters. A missing or changed OCR revision returns 409.
An empty or oversized OCR source returns 422. If extraction finds no prose,
the stream ends with an `error` event whose code is `no_text`.
A disconnected client aborts extraction or synthesis in progress.

### Document scan

For new local books, [PostgreSQL](../src/server/postgres/registrationScans.ts) queues a scan in the registration transaction. The [account queue](../src/server/ocr/registrationScans.ts) wakes on folder changes, workspace activation and the periodic page-text plan. It uses the same dispatcher, worker pool and cancellation endpoint as manual scans. `GET /api/tasks/status` reports the current book in `details.registrationScan` or `null` when idle.

The coordinator advances the registration cursor after each page attempt while the scan still owns the book. A page error or a missing model leaves a gap and the next page runs. On cancellation or a temporary preparation failure, the queue keeps the next page and the failure reason. A later wake can retry after one minute. A source change retires the obsolete request. The queue follows catalog moves and drops deleted books.

The [OCR router](../src/server/routes/ocr.ts) registers these endpoints when the local store supports page OCR lookups. They identify the book by `folder` and `filename`.

| Request | Result |
| --- | --- |
| `GET /api/ocr/scan/config` | `{ configured }` tells the viewer whether the default OCR model resolves. |
| `POST /api/ocr/scan` with book, `startPage: 1` and 1-based `priorityPage` | `202 { job }`. Scan the selected page first, then the remaining unsaved pages in order. |
| `POST /api/ocr/scan` with book and 1-based `startPage` | `202 { job }`. A second start for an active document returns its existing job. |
| `GET /api/ocr/scan?folder=…&filename=…` | `{ job }` with the active or recent job, or `null` when absent. |
| `POST /api/ocr/scan/cancel` with book and job `id` | `{ job }`. Only a matching running job enters cancellation. |
| `GET /api/ocr/scan/pages?folder=…&filename=…` | `{ pages, blankPages, speechPages? }`. Page indexes start at zero. `pages` lists searchable OCR results and `blankPages` lists cached blank results. For each nonempty read-aloud script, `speechPages` gives `{ pageIndex, ready, total }`. The counts cover sentences with cached audio for the selected voice and model, and all sentences in the script, respectively. |

The [PDFit dispatcher](../src/server/ocr/ocrScan.ts#createOcrScan) admits pages up to the selected AI server's limit across all documents. Pages reuse the stamp obtained during preparation for index lookups. Already indexed pages in the same batch share a fresh identity check. Dispatch sequences those checks across PDFs to stay below the library volume's I/O limit. Each completed page releases one admission. The next page comes from the ready document with the fewest pages in flight, with rotation for ties. PDF worker tasks extract the text layer or render a page before the [completion queue](../src/server/services/aiModelRequest.ts#streamAiCompletion) takes over vision inference. A single [scan result listener](../src/server/ocr/ocrService.ts#createOcrService) checks file identity before saving new results in receipt order. The [page edit coordinator](../src/server/pdf-page-edit/coordinator.ts#createPageEditCoordinator) cancels an active scan under the write lock before replacing the PDF or recovering a published replacement. A missing file or a different file stamp is a source change. A library access error keeps its original error code in the scan log.

Job snapshots expose `id`, `status`, `startPage`, `pageCount`, 1-based `activePages`, and `processedPages` (including saved blank pages and skipped DB hits). The worker determines the page count. In a manual scan, a retryable page error puts that page at the back of the document queue for up to three retries. A request validation error or OCR output or time limit ends work on that page. The [scan model](../src/front/model/ocrScanModel.ts) uses both page lists to calculate completion.

The [vision request](../src/server/ocr/visionOcr.ts#recognizeImageText) asks for readable page content and lets the model signal no text explicitly. Free uses the default OCR role's timeout for the full request, including the wait for the first text. The shared runtime defaults to a five-minute first-text deadline when the caller leaves it enabled. Reasoning frames leave that deadline in place.

The [dispatcher](../src/server/ocr/ocrScan.ts#createOcrScan) aborts queued and in-flight vision requests when a scan is cancelled. `cancelling` lasts until admitted work settles. A document error such as a source change, inaccessible source, or missing vision model during a manual scan also stops dispatch and records `failure` and `failedPage`. With the PostgreSQL catalog, [the scan record](../src/server/postgres/ocrRuns.ts) holds one job per book. Manual scans and registration scans share it. The worker publishes progress every two seconds and checks cancellation. Its 90-second lease must still be valid to save a page or advance the cursor. An expired job appears as failed. A new start takes a new token. The OCR cache and search index retain saved results through a restart.

An OCR edit checks the previous page payload under the same transaction that updates the search index. This includes the saved speech and summary. Translation saves compare the previous translation and, for generated translations from OCR, recheck the source revision. A conflicting edit returns HTTP 409. Clip OCR only accepts the pending attempt for the current capture. Speech readiness uses the cache location and model profile together.

After preparation, a running job includes `scanQueue`. Its 1-based `nextPage` starts the range of first attempts through `pageCount`, or is `null` once all first attempts have been dispatched. `retryPages` lists 1-based pages waiting for another attempt, including delayed retries. The [viewer grid](../src/front/components/ViewerToolbar/ScanControls.tsx#ScanPageGrid) uses this queue and `modelPages` to label pages. Saved text takes precedence over queue membership. `modelPages[page] === 'running'` marks an active vision request, including a response whose body is still streaming.

When an unloaded model or a temporary connection failure interrupts OCR, new vision calls for the selected endpoint, model and pinned backend share one pause. It starts at one second and doubles after a failure on a later attempt, up to 16 seconds. Concurrent failures from calls already in flight share the same pause. Manual scan retries for these errors have a minimum delay of one, two and four seconds. The model deadline starts after the wait.

For Free, `docker logs --timestamps pdfit-pdfit-1` includes `[ocr] scan` JSON records from the [dispatcher](../src/server/ocr/ocrScan.ts) and [vision request queue](../src/server/ocr/visionOcr.ts). Filter by the `jobId` from the scan API to follow dispatch, page stages, retries, cancellation, and the result. `work.failed` with `stopsDispatch: true` marks the document error that stopped dispatch. The page phases distinguish PDF worker wait, vision queue wait, the upstream request before response headers, response parsing, and cache or index persistence. The vision dispatch records the endpoint origin, model, timeout, and queue occupancy. Responses can record the HTTP status and the backend ID supplied by APIBond. Failures can record a classification, short code and network cause code. Logs exclude request and response bodies and configured headers. Save incident logs before recreating the container.

Clip bookmarks (`POST /api/bookmarks/:folder/:filename`, local files only) are queued
after the clip is saved. The `201` response carries `ocr.status: "pending"`. When
OCR finishes, `ocr` is `{ status, text, source, error, updatedAt }` (`updatedAt` ISO 8601):

| `status` | Meaning |
| --- | --- |
| `pending` | Queued. A restart leaves it pending and the next plan queues it again |
| `done` | `text` holds the clip text; `source` says which step read it |
| `unavailable` | No text layer and no vision model configured |
| `failed` | `error` holds the reason (task error, model HTTP status, timeout) |

`failed` and `unavailable` are not retried on their own. `POST /api/bookmarks/:id/ocr`
queues the clip again (`202`; `404` unknown id or the PDF is no longer local; `501` where the
store has no OCR methods). Finishing emits the `bookmarks-changed` server event. OCR state is stored in
`bookmarks.ocr_status`, `ocr_text`, `ocr_source`, `ocr_error` and `ocr_updated_at`; writing
it does not change `updated_at`, which tracks user edits. The `MetadataStore` methods are
optional (`getBookmark`, `listBookmarksWithOcrStatus`, `setBookmarkOcr`). A store without
them saves clips without OCR.

`GET /api/tasks/status` returns the scheduler state: `intervalMs`, `concurrency`,
`planCount`, `planning`, `nextPlanAt`, `pending`, `active`, one entry per task type
(`planned`, `pending`, `running`, `completedSincePlan`, `failedSincePlan`,
`completedTotal`, `failedTotal`, `lastPlanAt`, `lastPlanDurationMs`, `lastPlanError`,
`recentFailures`), and `details.thumbnail.lastPlan` (`sources`, `ready`, `failed`,
`queued`, `removed`, `complete`). `completed*` counts tasks that settled successfully,
not files that exist; the files on disk are the record of what was produced.
