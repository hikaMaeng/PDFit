# Neuron Robo

The reading companion in the Free viewer. The [viewer page](../src/front/pages/PdfViewerPage.tsx) shows it for a local library PDF, and the [router assembly](../src/server/bootstrap/createCommonRouters.ts) mounts it at `/api/book-bot` with the account's default chat model. The path and the `book-bot` directory names remain from the earlier chat bot, which was removed. Chat now lives in [Bot2](../../pdfit-bot2/README.md).

## Neuron Robo

In a Free library PDF, drag the blue robot by its body or focus it and press the arrow keys. The minus button folds it into a small face in the lower right. Click the face to return to the previous position. The robot talks when a message appears and cycles through ten gestures between messages. Click the robot to see a gesture immediately.

As you drag, Robo dangles from the neck. Its feet swing behind the pointer when you change direction. Let go and Robo lands with a small bounce, then picks up where it left off.

Robo's eyes and head follow the mouse or pen. On a touchscreen, Robo looks at your finger as soon as it touches the screen, even if you hold still. During a pinch, Robo follows the first finger until you lift it, then follows the remaining finger. When you lift the last finger, Robo looks straight ahead again. With reduced motion on, Robo makes smaller movements and still follows the pointer.

The bubble uses 12 px text with 5 px of padding on each side. Long messages scroll along the right edge. The 6 px thumb has the same rounded outline and translucent fill as the [viewer scrollbar](usage.md#page-scrollbar). Its length varies with the amount of text. The 5 px gap stays between the text and the scrollbar, and the controls stay in place below the message.

Robo starts open the first time you read a book. Each time you minimize or restore it, PDFit saves your choice for that book in your account. Reopening a book with Robo minimized shows only the small face. Robo waits for you to restore it before asking for a message.

The three antennae bend independently. Their tips trail the head when it turns. They move faster during speech and slow down when Robo dozes. While Robo prepares the next bubble, the tips light up in sequence. The lights pulse more slowly with reduced motion on. Robo keeps moving and following the pointer even after the lights go out.

The server sends a keepalive every 15 seconds while it prepares a bubble. Robo accepts the result as soon as it arrives. If the connection goes silent for a minute, the lights go out and generation pauses.

After a new bubble appears, Robo waits one minute before requesting the next one on that page. Turning a page cancels that request and drops the unseen bubble from the local queue. Robo waits 750 ms after the last page change before asking again. Minimizing Robo stops new requests, cancels the active request and pauses the display clock. If several viewers share a request, the server cancels queued or active model work when the last viewer disconnects. Restoring Robo resumes the display clock and uses the current page for the next request. The configured chat server receives book excerpts, recent ideas and relevant instructions. Usage depends on model speed and how long the viewer stays open.

Robo starts requests only in a visible tab with window focus. Switching windows or tabs resets the clock and cancels pending work. Robo keeps the request once the viewer receives the running event. The server sends that event when the model returns successful HTTP headers. APIBond does not report slot assignment, so losing focus during prefill can still cancel the request before those headers arrive. Returning to a page with a bubble restarts the full minute. A viewer waiting for its first bubble can ask immediately.

Each bubble shows the PDF page where the request began. On the same page, automatic changes wait for 60 seconds of visible time. A direct request replaces the displayed bubble when ready. The arrows revisit messages already shown. Only a successful move restarts the minute. Earlier remarks and lessons from another page remain available with the back arrow. The viewer fetches older entries in batches of 64. On a network error the last bubble stays visible. The viewer waits for a page change or an explicit retry.

The [companion route](../src/server/book-bot/robo/router.ts) runs in the account workspace and uses interactive priority for the first bubble on a page and for manual retries. Subsequent requests use background priority. Its history lives in `book_robo_messages`. The [reader model](../src/front/components/book-bot/robo/model.ts) owns the display queue for the open book.

### Lessons and quizzes

Robo chooses and writes a lesson or quiz in one request. Robo sends the full page up to 6,000 characters. On longer pages it selects a window around a passage that recent bubbles have covered least. Up to four outline headings help disambiguate terms. Only numbered passages from the page count as evidence for a lesson. A scanned page may need a separate OCR pass when no saved text is available. Set the level and length of explanations in the reader card. These settings belong to the book in this tab.

The [quiz plan](../src/server/book-bot/robo/quizPlan.ts) sets the depth, the way of asking, the spacing and any missed question to ask again from the reader's first answers in this book. A quiz offers three choices. Click one to see the correct answer and a brief explanation of your choice. Earlier quizzes use one shared explanation. Click **Try again** to solve it again. Choosing an answer or restarting gives you another minute.

The database keeps the question, options, answer key and explanation together. The first choice of each attempt goes to the reaction log. The selection on screen stays in the open viewer. Leaving the message and coming back starts a fresh attempt. Existing messages keep their original text.

One model response supplies the question, choices and feedback for each choice. The server checks the clue against the passage, rejects duplicate choices and keeps feedback aligned when it moves the answer. A missed question can return if the original passage is still available in saved text. Robo stays quiet on contents and reference pages.

### Reactions and the reader card

Like or dislike a bubble, add a reason or a short note, or dismiss it. Dismissing can be undone for ten seconds. These reactions, quiz answers, saved bubbles, your own comments and your questions to Bot go into a log. When four new ones have gathered, or at once after a note, a [reflection](../src/server/book-bot/robo/reflection.ts) asks the default chat model to turn them into short instructions. The code checks each proposed change before storing it.

The model receives instructions with their scope. The server counts only the IDs the model reports that apply to the selected kind. A reaction to one kind of lesson can teach Robo how to write that kind in future. The code checks the cited messages before accepting a change. Open **What the robot keeps in mind** from the bubble to read, add, edit or delete them, or to start a reflection. Robo cannot change an instruction you wrote and does not write a deleted one again. See the [design](../../../docs/14-reader-signal-plan.md) for the prompts and the rules.

### Saving a line to comments

The comment button to the left of the arrows copies the bubble on screen into a new comment. The text becomes the comment body and the bubble's PDF page becomes its reference page. A quiz is copied with its choices, answer and notes, so you can solve or edit it in **Comments**. Your current answer is not copied.

The comment shows a robot icon. The bubble gets a saved mark next to its page number. The mark stays after you delete the comment, and the button keeps working: each press adds another comment. If saving fails, the bubble says so, and pressing again reuses the same comment id to avoid a duplicate.

### How Robo chooses a lesson

If recent history has no bubble for this page and no missed quiz is due, Robo asks for one rule and its reason in two sentences. The second sentence explains how the first claim works or where the text applies it. Beginner lessons explain terms, general lessons give a decision criterion and advanced lessons highlight assumptions or exceptions. For subsequent bubbles the model chooses a lesson or quiz and writes it in [one request](../src/server/book-bot/robo/selection.ts). The server checks the cited passage and sentence format. No second model checks accuracy or rewrites the result. A rejected response pauses generation. The server remembers up to 256 failed input hashes per account workspace until eviction or restart. Reloading an older viewer with the same page, history, model and preferences skips inference. Changing the source text, settings or feedback changes the hash. **Retry** explicitly requests another attempt. An interrupted request leaves no failure record.

## Korean token bias

When the viewer language is Korean and the default LLM is `qwen4-35b` or `qwen4-35b-a3b`, the [inference policy](api.md#ai-model-requests) defaults `logit_bias` to `-80` per token for 58,913 tokens containing Han, hiragana or katakana characters and no Hangul. The [token table](../src/server/services/koreanTokenBias.ts#koreanTokenBias) uses Qwen4-35B-A3B tokenizer revision `c93e56b88723044caa5fb44d752795e41f7a0cc8`. Other tokenizers use their own token IDs and receive no bias table. [Tokenizer source](https://huggingface.co/Qwen/Qwen4-35B-A3B/tree/c93e56b88723044caa5fb44d752795e41f7a0cc8) · [Bundled license](../src/server/book-bot/assets/Qwen4-LICENSE)

The preset covers Korean viewer bot and librarian replies as well as Neuron Robo messages. This covers lessons, quizzes and feedback on each choice. The model names also accept the `qwen/` prefix. Saved messages keep their original text.

## API

The `folder` and `filename` query parameters identify the book.

| Request | Result |
| --- | --- |
| GET `/api/book-bot/robo` | Saved messages, newest batch first. `before=<message id>` reads older ones. |
| POST `/api/book-bot/robo` | A message for `page` and `language`. Optional fields are `depth` and `length` (1–3). The response carries `lesson` or `quiz`, or `idle: true` when no result qualifies. Send `Accept: text/event-stream` for SSE. Add `X-PDFit-Robo-Progress: 1` to receive a `{"running":true}` event before the result when model headers arrive. |
| POST `/api/book-bot/robo/events` | Stores up to 50 [reactions](../src/common/protocol/book-bot/roboFeedback.ts). Repeated keys are ignored. With `X-PDFit-Robo-Inactive: 1` this batch does not trigger a reflection. |
| GET `/api/book-bot/robo/card` | Instructions with their results, the quiz plan and the number of waiting reactions. |
| POST `/api/book-bot/robo/card` | Adds an instruction. Status 409 when the scope is full of your own lines. |
| PATCH, DELETE `/api/book-bot/robo/card/<id>` | Changes or removes an instruction. |
| POST `/api/book-bot/robo/reflect` | Runs a reflection now and returns the card. |

## Storage

[PostgreSQL](../src/server/postgres/bookBot.ts#createPostgresBookBot) keeps messages in `book_robo_messages`. The book foreign key follows a rename or move and drops messages when the library record is deleted. `book_robo_events` holds the reaction log, `book_robo_guides` the reader card and `book_robo_reflection` the single run slot of the account. Dismissed messages stay in the table so that Robo avoids the topic. The tables `book_bot_sessions`, `book_bot_scan_jobs` and `book_bot_clip_descriptions` still exist with the data saved by the removed chat bot. No screen reads the conversations; a PDF page edit still moves their page references.
