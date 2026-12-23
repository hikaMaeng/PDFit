# Viewer Bot

The [capability audit](book-bot-capabilities.md) maps viewer actions to model inputs, saved records and tests.

Free enables Bot from [the viewer entry](../../../apps/pdfit/src/front/viewer-main.tsx) and mounts its router with the [Settings model resolver](../../../apps/pdfit/src/server/index.ts#resolveChatModel). [The floating view](../src/front/components/book-bot/BookBot.tsx#BookBotPanel) and [book-scoped model](../src/front/components/book-bot/model.ts#getBookBotModel) can be composed into another reading surface. The current PostgreSQL adapter uses the local library's book identity.

## Neuron Robo

In a Free library PDF, drag the blue robot by its body or focus it and press the arrow keys. The minus button folds it into a small face in the lower right. Click the face to return to the previous position. The eyes and head follow the pointer. The robot talks when a message appears and cycles through ten gestures between messages. Click the robot to see a gesture immediately. The reduced motion setting makes body movements smaller.

The three antennae bend independently. Their tips trail the head when it turns. They move faster during speech and slow down when Robo dozes.

While the robot and tab are visible, each accepted line starts another request for the page then on screen. Turning a page leaves the pending request alone. Minimizing Robo stops new requests and retries, cancels the active request and pauses the display clock. If several viewers share a request, the server cancels queued or active model work when the last viewer disconnects. Restoring Robo resumes the display clock and uses the current page for the next request. Switching tabs pauses new requests and the clock but lets an active request finish. The configured chat server receives book excerpts, recent ideas and relevant notes. Usage depends on model speed and how long the viewer stays open.

Each bubble shows the PDF page where the request began. Automatic changes follow generation order and wait for 60 seconds of visible time. The arrows revisit messages already shown. Only a successful move restarts the minute. Reopening the book starts at the latest saved idea. The viewer fetches older entries in batches of 64. On failure the last bubble stays visible and the viewer retries after five minutes.

The [companion route](../src/server/book-bot/robo/router.ts) shares Bot's workspace and model queue at background priority. Its history lives in `book_robo_messages`, separate from chats. The [reader model](../src/front/components/book-bot/robo/model.ts) owns the display queue for the open book.

### Questions and quizzes

Robo mixes observations with open questions and short multiple-choice quizzes. It leaves at least one ordinary message between questions. A quiz offers three choices. Click one to see the correct answer and a brief explanation of your choice. Earlier quizzes use one shared explanation. Click **Try again** to solve it again. Choosing an answer or restarting gives you another minute.

The database keeps the question, options, answer key and explanation together. Your choice stays in the open viewer. Leaving the message and coming back starts a fresh attempt. Existing messages keep their original text.

A separate model request checks each quiz against the passage without seeing the answer index or draft explanation. The reviewer explains each option in the order displayed. If the reviewer rejects the options or picks a different answer, Robo tries an observation instead. On a contents or references page, it looks for prose elsewhere in the book.

### Saving a line to comments

The comment button to the left of the arrows copies the bubble on screen into a new comment. The text becomes the comment body and the bubble's PDF page becomes its reference page. A quiz is copied with its choices, answer and notes, so you can solve or edit it in **Comments**. Your current answer is not copied.

The comment shows a robot icon. The bubble gets a saved mark next to its page number. The mark stays after you delete the comment, and the button keeps working: each press adds another comment. If saving fails, the bubble says so, and pressing again reuses the same comment id to avoid a duplicate.

### How Robo chooses a line

Robo looks for a passage that recent bubbles have covered least. It compares groups of three consecutive characters in the text and the message history. On a long page it can move the text window to include that passage. It uses up to 14 distinct messages from the last 32, keeping the latest six first and giving priority to earlier messages about the same page. On a divider, contents page or bibliography it picks a single passage elsewhere in the book. A second draft can use the next passage. Each new request samples the book again, even when nothing has been saved. For Korean drafts it shares just the opening words of previous bubbles with the writer to limit imitation. The reviewer still sees the complete lines.

The model drafts three one-sentence reactions. A friend might point out a detail that changes a decision, offer a small experiment with its likely result, or connect two details in a scene. For fiction, a shift in a character’s choice of words can be enough. The [selector](../src/server/book-bot/robo/voice.ts) checks that each clue occurs in the current passage or, for sparse pages, in the supplied book material. It filters copied lines, repeated questions and close matches to previous messages.

In a separate conversation the same model checks the candidates for factual errors, repeated ideas, awkward language and summaries. To select a line it must return its number and identify a benefit for the reader. If it rejects the set, the next draft receives the rejected lines and guidance about the reason. Only a selected candidate can enter the history. Robo allows one new draft if the first set is unusable or rejected. If neither set passes, it keeps the current bubble and tries again in 15 seconds. Transport failures go straight to the five-minute retry. For Qwen4 and Qwen36 35B, Robo requests non-thinking mode for both steps. This setting applies only to Robo. The second request adds latency and can still miss errors.

## Dismissing errors

Select × at the right edge of a message to dismiss it. The Bot panel stays open and keeps your draft and attachments. If the conversation failed to load, **Retry** stays available.

When a refresh brings in a new answer, Bot clears the previous send or configuration error. If the reply matches the pending turn, Bot removes its duplicate draft. A reply to a different question leaves your draft intact. Returning to the tab without a new reply keeps the error visible.

## Concurrent chats

Open **Chat history** or **New chat** while Bot is answering. The original reply continues in the background. It appears in its own chat, with any partial reply visible when you return before it finishes. Drafts and attachments stay with their chats while the viewer is open. Closing and reopening the Bot panel restores the selected chat. Reloading the viewer opens the latest saved chat.

Each chat accepts one pending question at a time. Separate chats can submit questions independently. In Free, the default LLM concurrency determines how many model calls run at once. Chat history shows the first question while it waits for a reply and title. PostgreSQL stores the initial chat with its first successful reply, or earlier if a tool schedules a scan in it.

## Context meter

Hover over the ring above **Send question** or press Tab from the question field. The tooltip shows the percentage used, the percentage left and the token counts. The ring turns amber at 80% and red at 95%.

A new chat starts at zero. During generation, the ring estimates the input for the current model call, including tool definitions and images. When the answer arrives, Bot saves the provider's `usage.total_tokens` if available. Otherwise it estimates the input and output, including reasoning, and labels the result as an estimate. Each tool round replaces the previous reading. Unsent drafts and reserved space for output do not count.

Reopening a chat restores its last reading and the context limit used for that request. For older chats without a reading, Bot estimates only the saved summary and subsequent messages. The limit comes from the Bot model settings and defaults to 16,384 tokens. If neither a saved reading nor a configured model is available, the ring stays hidden.

## Answer context

Opening a chat loads the open book's title and original table of contents. The [viewer model](../src/front/components/book-bot/model.ts) reads the PDF's embedded outline if the server has no stored copy. An empty stored outline records a deletion. The model receives the full available outline, the active dialogue and the reader's question before any search.

Free sends the available function definitions with the first model request. It includes the current viewer page when the viewer has opened the PDF. A direct answer runs zero embedding searches. When the model calls a search tool, the server embeds the tool's `query` and returns the matching excerpts in a tool message for the next model round. [Agent loop](../src/server/book-bot/agent.ts#runBookAgent) · [Library tools](../src/server/book-bot/libraryTools.ts#createBookBotLibraryTools)

| Tool | Arguments and result |
| --- | --- |
| `search_current_book` | A semantic query. Search the open book for page OCR or reader annotations. |
| `list_related_books` | No arguments. List up to 10 other books by the number of tags they share with the open book. |
| `search_library_book` | A title or filename, an optional folder and a semantic query. Resolve one other book before searching it. An ambiguous name returns candidates for the model to disambiguate. Results carry the other book's identity and viewer page links. |
| `search_library_ocr` | A semantic query. Search indexed page OCR across the Free library. Each match includes the chunk text, book title, folder, filename, PDF page and a viewer citation. |
| `search_web` | Public search terms for a web search requested by the reader. DuckDuckGo returns up to six result titles, snippets and source links. |
| `pdf_page` | `ocr` reads saved OCR and accepts `offset`. `scan` queues a fresh scan and returns a job ID. `edit` stages a correction. `image` sends the model a full-page JPEG with a 1280-pixel longest edge on its next round. |
| `align_outline_pages_from_ocr` | No arguments. Checks the saved outline against indexed OCR across the open PDF and saves the revised page numbers with the reply. |
| `number_outline_titles_from_ocr` | Finds printed chapter and section numbers in saved OCR and adds them to unnumbered titles. An optional `rootKey` limits the edit to one heading and its descendants. |
| `book_clip` | `list` takes an optional page and offset. `get` reads clip OCR and its comment by ID. `create` takes one page, a normalized rectangle, and optional colors and clip comment. A clip from another book returns `clip_not_found`. |
| `book_comment` | `create` saves a comment on a PDF page. `attachPageImage` adds an image from the same page. `imageRect` limits that attachment to a region. |
| `page_translation` | `read_saved` reads saved output with an optional offset. `save_new` loads saved OCR and calls the configured translator. An optional `text` supplies a manual original. `source` and `target` use the viewer's language codes and default to the book's choices. |
| `pdf_document.inspect` | Server file path and byte size, total page count, first-page width and height in PDF points, and content types for up to five sampled pages. |
| `lookup_yes24_book` | YES24 product URL, matched title, ISBN, categories, description and table of contents when available. Uses the open book's title by default. Another title or an ISBN must appear in the latest question. |
| `book_index.read` | Optional term and offset. Read saved entries, the PDF position of printed page 1, and mapped destinations if the index has page breakpoints. |
| `book_index.import_ocr` | Create or extend the subject index using saved OCR from ordered PDF pages or supplied OCR text. The viewer's **Paste OCR text** parser merges printed references. The result includes the number of parsed terms and a sample of lines that need review. |
| `book_index.set_first_page` | Set the PDF destination of printed page 1 for a saved index. Changing the origin replaces the old page mapping, as in the viewer. |

For an explicit request such as `401,402,403,404 페이지의 OCR을 이용해서 인덱스를 구성해`, the Bot reads the four saved OCR pages and merges the parsed entries into the index without calling the model. If a page has no saved OCR, the Bot names it and stops the import before saving.

For `search_current_book` and `search_library_book`, PostgreSQL limits candidates to one exact folder and filename before ranking. Each lookup returns up to 12 excerpts with source type, optional PDF page and index status. The [catalog queries](../src/server/postgres/bookBot.ts#createPostgresBookBot) use existing book and tag records. [Book-scoped vector lookup](../src/server/embedding/store.ts#searchBook)

The [library OCR tool](../src/server/embedding/service.ts#searchLibraryOcr) uses the active embedding index and returns up to 12 excerpts, with at most one chunk per PDF page. It searches pages whose saved OCR has been indexed. The response reports the index status, including while indexing is in progress. The [web tool](../src/server/book-bot/webSearch.ts#searchDuckDuckGo) sends the search query to DuckDuckGo's HTML search endpoint. An upstream error produces a failed tool result. The [viewer](../src/front/components/book-bot/pageCitations.ts#bookBotWebCitationUrls) opens citations from the turn's web results in a new tab.

The model can answer directly or return structured tool calls. Free sends at most 21 definitions. The tool catalogue uses each enabled action's description, required fields and input alternatives in both the model schema and the server's argument check. This keeps an attachment-based comment distinct from a single-page comment even though both use `book_comment.create`. The server checks book state and permissions after checking arguments. The session keeps the final reply and ordered transcript, including legacy tool names. [Tool registration](../src/server/book-bot/libraryTools.ts#createBookBotLibraryTools) · [Shared schema](../src/common/protocol/book-bot/toolSchema.ts#groupedModelTool)

The model starts with the source named by the reader. Text inputs accept a transcription of the supplied image when the requested operation uses text. A scan starts a separate OCR job and consumes the change for that turn. After a prepared change or queued scan, the model receives a final round without tools. The server returns one result per call ID and allows up to six calls per turn.

For an OCR-based outline edit, the server looks for complete headings, including headings split across lines. A contents page can also supply a printed number when the OCR contains a unique matching footer. Neighbouring matches help distinguish repeated section titles. Unresolved rows keep their existing destinations. The reply receives the match and change counts. The edit card shows the saved outline.

### Korean token bias

When the viewer language is Korean and the default LLM is `qwen4-35b` or `qwen4-35b-a3b`, the [Bot request](../src/server/book-bot/answer.ts#answerBookQuestion) sets `logit_bias` to `-80` per token for 58,913 tokens containing Han, hiragana or katakana characters and no Hangul. The viewer sends its language with the question. Queued OCR notifications keep the language from the original turn. The [token table](../src/server/book-bot/koreanLogitBias.ts#bookBotKoreanLogitBias) matches ComicAI's table and uses Qwen4-35B-A3B tokenizer revision `c93e56b88723044caa5fb44d752795e41f7a0cc8`. Other tokenizers use their own token IDs and receive no bias table. [Tokenizer source](https://huggingface.co/Qwen/Qwen4-35B-A3B/tree/c93e56b88723044caa5fb44d752795e41f7a0cc8) · [Bundled license](../src/server/book-bot/assets/Qwen4-LICENSE)

[Neuron Robo](../src/server/book-bot/robo/idea.ts#generateRoboIdea) uses the same table for Korean drafts, reviews and retries. This covers observations, questions, quizzes and feedback on each choice. The model names also accept the `qwen/` prefix. Saved messages keep their original text.

## Extended actions

| Tool | Actions and input |
| --- | --- |
| `pdf_page` | Read native text or the question's current selection. Start, read, cancel, or retry a scoped range scan. |
| `book_clip` | Read the stored crop, update the clip's style or note, delete it, or rerun its OCR. |
| `book_comment` | Read, create, update, or delete a comment. Send reference PDF pages separately from its images. Retain an existing attachment by its image ID. |
| `page_translation` | Edit saved Markdown and read or set source and target preferences. |
| `book_annotation` | List, add, edit, or delete marks. Supply shape geometry in fractions of the page image and use a returned ID for edits. |
| `book_index` | Update printed-page mapping with ordered breakpoint rows. Use `removed: true` for a deleted location. |
| `book_details` | Find exact text or cover candidates and read or update tags, favorites, and the resume page. |
| `viewer` | Read and adjust tab state, navigate, select a phrase or drawing tool, open panels or chats, and use the tab's annotation history. |
| `pdf_document` | Inspect the file, download the original or a range, export Markdown or JSON, copy text, edit pages, and set or restore the library cover. |

The tool function name is the table's left column. Send the operation in `action` and include the fields it uses. See the [action schema](../src/common/protocol/book-bot/operation.ts) for field names. The server filters actions that need missing services, the current PDF revision, or a connected viewer tab. Existing chat activity remains readable.

A tab action runs in the viewer that sent the question after it receives the saved turn. The card records success in that tab after the command completes. A retry checks the recorded PDF revision again. A PDF page edit uses the viewer's existing file edit API and journal.

## Tool calls in the viewer

The [transcript](../src/server/book-bot/transcript.ts#createBookBotTranscript) orders sections by their first occurrence in the model response. Ordinary model text streams as it arrives, including text before or between tool calls. Text from the provider's `reasoning_content` or `reasoning` field appears in a smaller **Thinking** section. The section starts collapsed.

Each structured call has its own collapsed section named after the tool. Expanding it shows **Arguments** and **Response** as text. The arguments are the assembled function arguments, and the response is the payload sent back to the model after applying context limits. Calls from the same model batch have separate sections and results. The [agent](../src/server/book-bot/agent.ts#runBookAgent) executes them in index order and pairs results with the originating IDs. A search with matches shows its result count even if background indexing has failed work. The tool result records the staged edit. A successful turn receipt includes the applied change. Historical turns with tool summaries show the same per-tool sections with the details available in storage. [Viewer disclosure](../src/front/components/book-bot/BookBotToolActivity.tsx)

The [viewer disclosure](../src/front/components/book-bot/BookBotToolActivity.tsx#BookBotToolActivity) labels calls skipped after the sixth as **Tool call limit**. It labels evidence that exceeds the token budget as **Context limit**.

Set **Bot context limit (tokens)** on the LLM server to the available model window. Bot [counts Qwen3.6 and ToolSpace 35B A3B tokens locally](../src/server/book-bot/promptTokens.ts#bookBotPromptTokenCounter). Other models use a byte estimate. The default window is 16,384 tokens. When fitting the input, Bot leaves at least 4,096 tokens for the answer and 128 for chat-template differences. Bot omits output-token limits from model requests, so the provider can use the remaining context for reasoning and the reply. When the matches exceed the space left for evidence, Bot sends the best-ranked matches that fit and reports the omitted count.

Once the active dialogue reaches 80% of the model window, a separate model call updates its hidden summary before the agent starts. The summary combines the previous summary and unsummarized turns. The original outline remains a separate field. Earlier page references remain in dialogue metadata and can inform later searches. Bot compacts sooner when the base context and active conversation cannot fit together. Oversized history is summarized in fitting batches. A model window too small to fit the full outline and question fails the turn.

The bundled tokenizer is the [Qwen3.6-35B-A3B release asset](https://huggingface.co/Qwen/Qwen3.6-35B-A3B/blob/main/tokenizer.json) with its Apache-2.0 license. The SHA-256 of the uncompressed file is `5f9e4d4901a92b997e463c1f46055088b6cca5ca61a6522d1b9f64c4bb81cb42`.

## PDF and bookstore lookup

The [PDF inspection worker](../src/server/ocr/pdfPageTextTask.worker.ts#inspectDocument) samples evenly from the first page to the last. It reports visible text, hidden text with or without an image, images without text, or pages with neither. These signals describe the sampled pages. The path is the path in the PDFit server, such as `/app/data/books/…` in Docker. Width and height follow the first page's displayed rotation.

The [YES24 adapter](../src/server/services/tagSuggestion.ts#createYes24PublicBookLookup) sends the lookup title or ISBN to the public search page. The Bot sends the resulting product link and excerpts from available sections to the configured model. The viewer opens an HTTPS YES24 product link in a new tab.

## Editing from chat

| Tool | Change shown in the chat |
| --- | --- |
| `book_comment` with `create` | New comment attached to one PDF page. An optional image is rendered from the same PDF revision and stored with the comment. |
| `book_clip` with `create` | New clip, with region, border, fill and clip comment saved together. |
| `page_translation` with `save_new` | New result in the viewer's page translation panel. |
| `edit_book_outline` | Update a title, page link or nesting level by row key. Use `removeKeys` to remove individual entries. Send a complete outline to add or reorder rows. |
| `align_outline_pages_from_ocr` | Update page links matched against saved OCR. Unresolved entries keep their existing page links. |
| `number_outline_titles_from_ocr` | Add heading numbers found in saved OCR. Titles with ambiguous matches or existing numbers keep their current text. Page links and nesting stay the same. |
| `regenerate_book_outline` | With `source: "ocr"`, build and link a new outline from saved OCR across the PDF. The default uses its embedded outline or the viewer's YES24 fallback. Bot keeps the current outline if regeneration finds no usable page link. |
| `build_book_outline_from_text` | Build a replacement using the viewer's text parser and page matcher. Supply pasted contents text or an ordered list of PDF pages containing the original contents in saved OCR. Entries without a reliable match have no page link. |
| `delete_book_outline` | Reset the current book's table of contents. It stays empty on reload until rebuilt or edited. |
| `book_index.edit` | Add a term, rename it using `previousTerm`, replace its printed references, or delete it with `pages: null`. |
| `book_index.reset` | Reset the current book's index. Clears every entry and mapping, and restores the PDF position of printed page 1 to 1. |
| `pdf_page` with `edit` | Replacement of one exact passage or of the full saved OCR text for a PDF page. |

The [tool guide](../src/server/book-bot/answer.ts#answerBookQuestion) distinguishes the number shown in a title, such as `7.1`, from the PDF page opened by its link. Common standalone Korean requests such as “목차 번호를 고쳐줘” return a clarification before any model or tool call. When the reader gives the PDF pages of the original contents, the importer reads saved OCR for those pages directly.

For standalone requests such as “저장된 OCR로 목차를 생성해 줘”, [Bot](../src/server/book-bot/answer.ts#answerBookQuestion) calls the [OCR outline builder](../src/server/book-bot/outlineOcr.ts#buildOutlineFromSavedOcr) without a model round. The builder reads current-revision OCR in 32-page batches. It matches printed contents to body pages when it can verify the links. It can also use numbered chapter and section headings in the body. The reply reports OCR coverage and the number of linked entries. The existing outline remains in place when there are no linked entries.

Bot prepares at most one change per message. The server saves document metadata changes automatically before sending the saved turn. The viewer runs browser commands after that turn arrives. The edit card shows **Applied**, and the viewer refreshes the affected data. Retrying the same turn ID resumes an interrupted save. The [server](../src/server/book-bot/edits.ts#createBookBotEdits) checks the PDF revision and the relevant stored outline, index or OCR revision before writing. A conflict leaves the later edit in place. The OCR action also updates the text used by search, using the same service as the page OCR editor.

After a reset tool call, the server writes the reply from the prepared change. The card shows whether the reset was saved.

When Bot saves an outline change, the viewer invalidates its cached outline for that book. An open **Contents** popup reads the saved outline again. A closed popup reads it on the next open. If an outline request was already in flight, the viewer reads the saved version after that request finishes.

Clip and comment regions use fractions of the PDF page with a top-left origin. The PDF's displayed rotation and page box define the coordinates. The viewer's temporary deskew and color settings affect the screen. For a region described by its appearance, Bot reads the page image first. When the user supplies coordinates, Bot can submit the clip directly. Assets render outside the book write lock. A revision check precedes the write. Image bytes live in the clip or comment store. [Page asset rendering](../src/server/book-bot/edits.ts#renderBotPageAsset)

The [translation service](../src/server/page-translation/service.ts#createPageTranslationService) serves both the page translation panel and Bot. It compares the original OCR revision and the saved result before writing. The page translation event refreshes the open panel. A fresh OCR scan runs as a separate job. Its follow-up message has read access and reports the result.

## Ideas from the current page

**Ideas** sends the current PDF page to the [idea request handler](../src/server/book-bot/ideas.ts#answerBookIdea). Bot reads that page, the full range of its most specific linked contents entry, and linked introductions or prefaces. When the outline has no linked introduction, Bot checks the first six pages for opening material. The request uses saved OCR or reads the PDF. If needed, it uses the configured vision model without saving the OCR. A long range is summarized in batches before the final question.

An unreadable current page returns 422. An unreadable page elsewhere is counted in its range. No Bot tools are enabled for this request. The generated question is saved in the current chat. [Chrome test plan](../../../apps/pdfit/tests/plans/viewer-bot-ideas-20261210.md)

## Images in chat

Paste an image into **Question** or open **Attach images** to paste, choose files, preview or remove attachments. A message can contain only images. The [image handler](../src/server/book-bot/images.ts#prepareBookBotImages) accepts up to three PNG, JPEG or WebP files of 3 MiB each. The configured Bot LLM receives resized images in OpenAI-compatible `image_url` parts. Choose a model that accepts images and tool calls. The transcript retains attachment names. Image bytes are sent for the current message and removed from the draft after it saves.

## Related book citations

The [agent loop](../src/server/book-bot/agent.ts#runBookAgent) supplies ready-to-use Markdown citations for the other-book page URLs it returns to the model. Before saving the final reply, [citation normalization](../src/server/book-bot/answerText.ts#normalizeBookBotOtherCitations) links matching bare URLs and page markers written beside a unique result's title or filename, including `「Other book」(p. 105)`. Explicit Markdown links, code and ambiguous page markers retain their original meaning. The viewer's plain PDF page notation refers to the open book when no source book is resolved.

## API

The [wire contract](../src/common/protocol/book-bot/index.ts) identifies each book with the `folder` and `filename` query parameters. These endpoints use the Free runtime's local library.

| Method and route | Behavior |
|---|---|
| GET `/api/book-bot/sessions` | Start times and titles in newest-first order. |
| GET `/api/book-bot/sessions?id=latest` | Latest session or a null session, plus the base book context. |
| GET `/api/book-bot/updates?id=<session UUID>` | Session change notifications over SSE. On connection or notification the viewer reloads the session and preserves the reader's draft. |
| GET `/api/book-bot/sessions?id=<uuid>` | Full visible transcript and base book context. |
| POST `/api/book-bot/sessions?id=<uuid>` | Start an empty session with a retry-safe operation ID and read the base book context. |
| POST `/api/book-bot/turns` | Send the message, `sessionId`, `turnId`, `revision`, and optional `currentPage` and `images`. With `idea: true`, send `currentPage` and a localized request label in `question`. Omit images, viewer state and selected text. The saved turn can include an edit card and attachment names. |
| POST `/api/book-bot/edits` | Apply a pending edit from an earlier chat or client, identified by `sessionId` and `turnId`. Returns 204 on apply or replay, 409 when the source has changed. |

Send `Accept: text/event-stream` and `X-PDFit-Bot-Progress: 5` for `part` frames and the `saved` receipt. The [part format](../src/common/protocol/book-bot/transcript.ts) uses `index` for position and identity within the turn. Append `text` and `thinking` fragments to their part, and replace `tool` parts with their latest snapshot. The `saved` receipt carries the complete `parts` array. If it exceeds the SSE frame limit, the receipt carries `partsDeferred` and the viewer fetches the saved session. Version `4` uses final-answer `delta` frames and `tool` frames for start and finish. Earlier versions retain their prior progress and final-answer formats. After the stream opens, generation or persistence failures arrive as a terminal `error` frame. Without the SSE accept header, the route returns the JSON session document.

Each model call within the turn enters the [shared AI queue](api.md#ai-model-requests) with the same priority as automatic tagging. The viewer shows `queued` while the call waits and resumes the active phase when the worker takes it. All model rounds share a worker-time deadline. Each foreground embedding call uses the embedding queue and starts its own timeout when dispatched.

When tool use ends, [the agent](../src/server/book-bot/agent.ts#runBookAgent) asks for a final reply. If that round returns a tool call or raw tool syntax, [answer generation](../src/server/book-bot/answer.ts#answerBookQuestion) makes one more model request within the same deadline. It sends prior tool results and images as reference data. The retry cannot run tools. The viewer receives text from a final round only after the server checks it.

The [router](../src/server/book-bot/router.ts#createBookBotRouter) returns 409 for a stale revision or a concurrent turn in the same chat and 503 for missing LLM configuration before opening the stream. An interrupted, incomplete, or still invalid reply ends the turn with 502. Logs include the turn ID and tool failure reason or model error code. Retrying a valid completed turn ID returns the saved turn without generating it again.

## Storage

[PostgreSQL](../src/server/postgres/bookBot.ts#createPostgresBookBot) keeps session IDs, initial timestamps, first-turn titles, and ordered exchanges. The book foreign key follows a rename or move and drops conversations when the library record is deleted. The initial draft is stored with its first successful turn. A user-created **New chat** is stored immediately. PostgreSQL admits one append per session revision. The same write stores added page references and advances the hidden summary when needed. The public transcript includes the original exchanges. No database connection stays checked out during model generation.

The server commits the exchange and transcript together when the upstream model finishes successfully, then emits `saved`. If the browser disconnects, the upstream request can still finish and commit. On generation failure, the viewer keeps the draft and any streamed parts in memory for inspection. A historic reply containing raw tool syntax has an empty public answer and appears as a retry notice. The original row and session revision remain in storage.

## Verification

The [page selection test plan](../../../apps/pdfit/tests/plans/book-bot-page-selection-20261127.md) checks both model inputs, OCR selection, repeated rollovers and viewer streaming.

Locate the toolbar button and nonmodal dialog by **Bot**. Inside the dialog, locate **Question**, **Send question**, **Chat history**, **New chat**, and **Attach images** by label or role. Saved edit cards expose **Applied** as a status. **Attach images** opens a modal of the same name. The drag handle is titled **Move Bot window** and accepts arrow keys. History is a named list of buttons with title text and a `time[datetime]` start time.

PostgreSQL keeps scan requests through server restarts. On completion the server waits for the active turn to finish, writes the notice in the requesting chat, and passes the original request back to the model. A failed scan also gets a notice. Readers can reopen the chat to see the result.

The [Bot tools test plan](../../../apps/pdfit/tests/plans/book-bot-tools-20261130.md) covers automatic edits, OCR index import, scan notifications and page images.

The [browser test plan](../../../apps/pdfit/tests/plans/viewer-book-bot-20261126.md) uses the deployed viewer build, PostgreSQL, a synthetic library and an OpenAI-compatible fixture upstream.

The [concurrent chats test plan](../../../apps/pdfit/tests/plans/book-bot-multisession-20261202.md) holds two replies open and checks session switches, draft recovery and persistence.

The [streaming test plan](../../../apps/pdfit/tests/plans/ai-streaming-20261126.md) checks early rendering, commit timing, disconnects and retries.

Bot renders text such as `p.9`, `P. 9` and `[PDF p. 9]` as [viewer page links](../src/front/components/book-bot/pageCitations.ts#remarkPdfPageCitations). A link targets the first page of an inline range. Page numbers must fit the current PDF. Existing saved replies use the same renderer.

The [context and page links test plan](../../../apps/pdfit/tests/plans/bot-context-links-20261126.md) checks progress before answer text and navigation from both fresh and restored messages.
