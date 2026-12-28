# Neuron Robo

The reading companion in the Free viewer. The [viewer page](../src/front/pages/PdfViewerPage.tsx) shows it for a local library PDF, and the [router assembly](../src/server/bootstrap/createCommonRouters.ts) mounts it at `/api/book-bot` with the account's default chat model. The path and the `book-bot` directory names remain from the earlier chat bot, which was removed. Chat now lives in [Bot2](../../pdfit-bot2/README.md).

## Neuron Robo

In a Free library PDF, drag the blue robot by its body or focus it and press the arrow keys. The minus button folds it into a small face in the lower right. Click the face to return to the previous position. The eyes and head follow the pointer. The robot talks when a message appears and cycles through ten gestures between messages. Click the robot to see a gesture immediately. The reduced motion setting makes body movements smaller.

Robo starts open the first time you read a book. Each time you minimize or restore it, PDFit saves your choice for that book in your account. Reopening a book with Robo minimized shows only the small face. Robo waits for you to restore it before asking for a message.

The three antennae bend independently. Their tips trail the head when it turns. They move faster during speech and slow down when Robo dozes.

While the robot and tab are visible, it keeps one bubble ready ahead of the reader. It asks for the next one, for the page then on screen, when that bubble appears. Turning a page leaves the pending request alone. Minimizing Robo stops new requests and retries, cancels the active request and pauses the display clock. If several viewers share a request, the server cancels queued or active model work when the last viewer disconnects. Restoring Robo resumes the display clock and uses the current page for the next request. Switching tabs pauses new requests and the clock but lets an active request finish. The configured chat server receives book excerpts, recent ideas and relevant notes. Usage depends on model speed and how long the viewer stays open.

Each bubble shows the PDF page where the request began. Automatic changes follow generation order and wait for 60 seconds of visible time. The arrows revisit messages already shown. Only a successful move restarts the minute. Reopening the book starts at the latest saved idea. The viewer fetches older entries in batches of 64. On failure the last bubble stays visible and the viewer retries after five minutes.

The [companion route](../src/server/book-bot/robo/router.ts) runs in the account workspace and shares its model queue at background priority. Its history lives in `book_robo_messages`. The [reader model](../src/front/components/book-bot/robo/model.ts) owns the display queue for the open book.

### Questions and quizzes

Robo mixes observations with open questions and short multiple-choice quizzes. It leaves at least one ordinary message between questions. The [quiz plan](../src/server/book-bot/robo/quizPlan.ts) sets the depth, the way of asking, the spacing and any missed question to ask again from the reader's first answers in this book. A quiz offers three choices. Click one to see the correct answer and a brief explanation of your choice. Earlier quizzes use one shared explanation. Click **Try again** to solve it again. Choosing an answer or restarting gives you another minute.

The database keeps the question, options, answer key and explanation together. The first choice of each attempt goes to the reaction log. The selection on screen stays in the open viewer. Leaving the message and coming back starts a fresh attempt. Existing messages keep their original text.

A separate model request checks each quiz against the passage without seeing the answer index or draft explanation. The reviewer explains each option in the order displayed. If the reviewer rejects the options or picks a different answer, Robo tries an observation instead. On a contents or references page, it looks for prose elsewhere in the book.

### Reactions and the reader card

Like or dislike a bubble, add a reason or a short note, or dismiss it. Dismissing can be undone for ten seconds. These reactions, quiz answers, saved bubbles, your own comments and your questions to Bot go into a log. When four new ones have gathered, or at once after a note, a [reflection](../src/server/book-bot/robo/reflection.ts) asks the default chat model to turn them into short instructions. The code checks each proposed change before storing it.

The writer and the reviewer receive only these instructions, never the log. Lines you wrote yourself apply to every bubble and quiz. A line Robo drew from your reactions is a guess, so only some of the candidates try it, unless it says what to avoid. Without instructions the line prompts are the same as before. Open **What the robot keeps in mind** from the bubble to read, add, edit or delete them, or to start a reflection. Robo cannot change an instruction you wrote and does not write a deleted one again. See the [design](../../../docs/14-reader-signal-plan.md) for the prompts and the rules.

### Saving a line to comments

The comment button to the left of the arrows copies the bubble on screen into a new comment. The text becomes the comment body and the bubble's PDF page becomes its reference page. A quiz is copied with its choices, answer and notes, so you can solve or edit it in **Comments**. Your current answer is not copied.

The comment shows a robot icon. The bubble gets a saved mark next to its page number. The mark stays after you delete the comment, and the button keeps working: each press adds another comment. If saving fails, the bubble says so, and pressing again reuses the same comment id to avoid a duplicate.

### How Robo chooses a line

Robo looks for a passage that recent bubbles have covered least. It compares groups of three consecutive characters in the text and the message history. On a long page it can move the text window to include that passage. It uses up to 14 distinct messages from the last 32, keeping the latest six first and giving priority to earlier messages about the same page. On a divider, contents page or bibliography it picks a single passage elsewhere in the book. A second draft can use the next passage. Each new request samples the book again, even when nothing has been saved. For Korean drafts it shares just the opening words of previous bubbles with the writer to limit imitation. The reviewer still sees the complete lines.

The model drafts three one-sentence reactions. A friend might point out a detail that changes a decision, offer a small experiment with its likely result, or connect two details in a scene. For fiction, a shift in a character’s choice of words can be enough. The [selector](../src/server/book-bot/robo/voice.ts) checks that each clue occurs in the current passage or, for sparse pages, in the supplied book material. It filters copied lines, repeated questions and close matches to previous messages.

In a separate conversation the same model checks the candidates for factual errors, repeated ideas, awkward language and summaries. To select a line it must return its number and identify a benefit for the reader. If it rejects the set, the next draft receives the rejected lines and guidance about the reason. Only a selected candidate can enter the history. Robo allows one new draft if the first set is unusable or rejected. If neither set passes, it keeps the current bubble and tries again in 15 seconds. Transport failures go straight to the five-minute retry. For Qwen4 and Qwen36 35B, Robo requests non-thinking mode for both steps. This setting applies only to Robo. The second request adds latency and can still miss errors.

## Korean token bias

When the viewer language is Korean and the default LLM is `qwen4-35b` or `qwen4-35b-a3b`, [Neuron Robo](../src/server/book-bot/robo/idea.ts#generateRoboIdea) sets `logit_bias` to `-80` per token for 58,913 tokens containing Han, hiragana or katakana characters and no Hangul. The [token table](../src/server/book-bot/koreanLogitBias.ts#bookBotKoreanLogitBias) matches ComicAI's table and uses Qwen4-35B-A3B tokenizer revision `c93e56b88723044caa5fb44d752795e41f7a0cc8`. Other tokenizers use their own token IDs and receive no bias table. [Tokenizer source](https://huggingface.co/Qwen/Qwen4-35B-A3B/tree/c93e56b88723044caa5fb44d752795e41f7a0cc8) · [Bundled license](../src/server/book-bot/assets/Qwen4-LICENSE)

The table applies to drafts, reviews and retries. This covers observations, questions, quizzes and feedback on each choice. The model names also accept the `qwen/` prefix. Saved messages keep their original text.

## Outline from saved OCR

The study comic batch builds a missing outline with [this reader](../src/server/book-bot/outlineOcr.ts#buildOutlineFromSavedOcr). It looks for complete headings, including headings split across lines. A contents page can also supply a printed number when the OCR contains a unique matching footer. Neighbouring matches help distinguish repeated section titles. Unresolved rows stay unlinked.

## API

The `folder` and `filename` query parameters identify the book.

| Request | Result |
| --- | --- |
| GET `/api/book-bot/robo` | Saved messages, newest batch first. `before=<message id>` reads older ones. |
| POST `/api/book-bot/robo` | A new message for `page` and `language`. Send `Accept: text/event-stream` for SSE. |
| POST `/api/book-bot/robo/events` | Stores up to 50 [reactions](../src/common/protocol/book-bot/roboFeedback.ts). Repeated keys are ignored. |
| GET `/api/book-bot/robo/card` | Instructions with their results, the quiz plan and the number of waiting reactions. |
| POST `/api/book-bot/robo/card` | Adds an instruction. Status 409 when the scope is full of your own lines. |
| PATCH, DELETE `/api/book-bot/robo/card/<id>` | Changes or removes an instruction. |
| POST `/api/book-bot/robo/reflect` | Runs a reflection now and returns the card. |

## Storage

[PostgreSQL](../src/server/postgres/bookBot.ts#createPostgresBookBot) keeps messages in `book_robo_messages`. The book foreign key follows a rename or move and drops messages when the library record is deleted. `book_robo_events` holds the reaction log, `book_robo_guides` the reader card and `book_robo_reflection` the single run slot of the account. Dismissed messages stay in the table so that Robo avoids the topic. The tables `book_bot_sessions`, `book_bot_scan_jobs` and `book_bot_clip_descriptions` still exist with the data saved by the removed chat bot. No screen reads the conversations; a PDF page edit still moves their page references.
