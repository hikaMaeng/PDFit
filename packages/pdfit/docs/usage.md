# Usage

`apps/pdfit` imports the shared client and server surfaces, then adds the Settings
UI and `/api/settings` router through the service extension points.

## PDF upload

왼쪽 폴더 목록의 연필 아이콘으로 기본 폴더와 일반 폴더의 이름을 변경할 수
있습니다. 이름 변경 후 열린 폴더 주소도 새 이름으로 바뀝니다. 기본 폴더는
이름만 변경할 수 있고 삭제할 수 없습니다.

Open a folder and either select one or more PDFs with the upload button or drag
the files onto the folder content area. A drop overlay confirms the target, and
non-PDF files are ignored with an error message.

The folder toolbar shows the PDF count and switches between list and cover views.
Open an individual row's controls or the cover card's **File actions** menu to
move or delete that PDF.

The Docker runtime accepts files up to 2048 MB each by default. Set
`PDFIT_MAX_UPLOAD_MB` in the root `.env` to an integer from 1 through 10240 to
override the limit. Files over the configured limit receive HTTP 413 with a
clear message instead of an internal-server error.

## Replace a book cover

Open [Use a real book cover](../src/front/components/RealCoverDialog.tsx#RealCoverDialog)
from a library book. Paste screenshots into the open dialog or select **Upload images**
to add JPEG, PNG or WebP files. Each image appears as a card, and you can keep
adding images or search again in the same dialog. Select a card to save it as
the cover. **Restore first page** brings back the PDF's first page.

## Document export

Open a PDF and use the download action in the document header. The dialog shows
the active filename and **내보내기** downloads that PDF directly; it does not
offer Markdown or JSON data formats.

Export is read-only. It does not rewrite the Google Drive or local source PDF,
and it does not include account, billing, credential, or legal-policy data.
When the browser does not expose a native save-file picker, the visible download
control is a direct browser link to the same PDF with `download=1`. The service
sends an attachment response with both an ASCII fallback and UTF-8 filename,
instead of an inline viewer document. On iPad Safari, the dialog states that
the file goes to the download location configured in Safari. The dialog remains
open after the link click so the browser's download action is not interrupted.

## Same-account library sync

When PC and tablet use the same service origin and Google account, each browser
revalidates its account-scoped folder and tag snapshot on login, window focus,
visibility return, and while the tab remains visible. Pending local metadata
writes and in-progress folder changes are preserved rather than replaced by a
remote snapshot. The folder refresh action also revalidates tags. Different
service origins or different Google OAuth applications are not assumed to share
the same hidden Google Drive app-data storage.

## Favorites

The sidebar has a **즐겨찾기** (Favorites) entry above the tag section, with a count. Every cover card (top-left
corner of the cover) and every list row (before the file name) carries a star: an empty star marks the book as a
favorite, a filled one removes the mark. The favorites view lists only marked books, newest mark first; turning a
star off there removes the book from the view at once. The same star state shows on every page that lists the
book, and a change made in another window arrives through the `favorites-changed` event.

Favorites are read from the metadata database only; opening the view or toggling a star never touches the library
volume. Whether the file still exists is reconciled only where PDFit already checks files: the watcher's change
handling, file deletion and folder deletion call `purgeFile`/`purgeFolder`, which also delete the favorite row.
Moving a file to another folder purges the old location, so a favorite does not follow a moved file (the same as
its tags). A runtime whose metadata store has no favorites (`501`) shows neither the star nor the sidebar entry.

## Manage tags

[TagManagementDialog](../src/front/components/TagManagementDialog.tsx#TagManagementDialog) is up to 720px wide and fits within narrow viewports. The [autocomplete popup](../src/front/components/ManualTagInput.tsx#ManualTagInput) uses the dialog body width and shows four options per row, ordered left to right. Long option labels wrap to two lines. The popup leaves the recent-tag buttons accessible. Selecting a recent tag submits the same add action as typing a tag and pressing Enter.

[Tag history](../src/front/model/recentTags.ts#recentTagsForScope) saves up to three distinct names after successful manual additions. It is stored per browser origin and library account. The input offers only names present in the available tag list, so a removed name becomes unavailable the next time the list is loaded.

## Tag folders

The folder-plus icon in the sidebar **태그** header (left of the index icon) asks for a name and creates a tag folder.
Folders sit directly below **미분류** and above ungrouped tags. Select the folder name or icon to open its index.
The cards show only tags in that folder with at least one book. The summary counts each book once per tag.
The arrow beside the folder expands or collapses its tag list. The index icon beside **태그** shows all tags.
Click a tag to open its book list. Use the pencil to edit the folder name and icon color. Its tags and this browser’s expanded or
collapsed state are preserved. Use the up or down arrow to swap it with the next folder in that direction. Folders
start in name order. After the first move, the library saves the order and lists new folders after the ordered ones.

Drag a tag by its name onto a folder to group it there. On a touchscreen, press and hold the name before dragging. Grouped tags appear in their folders and disappear from the ungrouped list.

To add a tag to another folder, drag it there from its current folder. Open the tag and use
**Remove from tag folder** in the header. If the tag belongs to several folders, select one.
After it leaves its last folder, the tag returns to the ungrouped list and the button changes to
**Move to tag folder**. Deleting a folder preserves the tags and their books.
Deleting a tag removes it from every folder. A runtime whose metadata store has no
tag folders (`501`) shows neither the button nor the folders.

## Book comments Markdown

Open **Comments** from a cover card, a library list row, or the PDF.js or PDFGPU
viewer toolbar. Enter Markdown in the comment text area. Saving stores the
source text and reopening the editor returns that text.

Enter one or more PDF page numbers in **Reference pages**, separated by commas
or spaces. The viewer fills this field with the PDF page active when you open a
new comment. Editing a comment with saved references keeps those values. Clear
the field to save a comment without page references.

In the viewer, **Latest** shows all posts in newest-first order. **Current page**
shows posts that reference the active PDF page. Changing PDF pages refreshes
that list from its first page. An open draft keeps its text and page numbers
until you save or cancel it.

Choose **Attach images** while creating or editing a post. Add up to four PNG,
JPEG, WebP or GIF files of up to 3 MiB each. You can save an image-only post.
Uploaded images fill the post width and keep their proportions.

In the PDF viewer, drag the title to move the window and the bottom-right
handle to resize it. Focus either handle to use the arrow keys. The browser
remembers the size and position for each book. The window stays at least
320 × 300 px when the available viewer area permits.

The [Markdown renderer](../src/front/components/markdown/PdfitMarkdown.tsx)
formats existing and new comments, published posts and replies. The viewer bot,
librarian, Neuron Robo, quizzes, OCR, translations, summaries and narration
scripts use the same renderer. Copying a bot answer keeps its Markdown source.
It supports line breaks, headings, emphasis, links, images, quotes, lists,
code blocks, and GitHub-style tables, task lists, strikethrough, and footnotes.
Task lists display their saved checked state. Comments show raw HTML as text.

### Page ranges, formulas and diagrams

Write `11~13페이지` and `47~48쪽` without escaping the tilde. Only paired
double tildes strike out text, as in `~~old text~~`. In `**"핵심"**입니다`,
the closing quote stays bold and the Korean ending stays outside the emphasis.

Use `$x_i^2$` or `\(x_i^2\)` within a sentence. For a separate equation, use
`$$\sum_{i=1}^n i$$` or put `\[` and `\]` on their own lines around the formula.
KaTeX also renders fenced `math`, `tex` and `latex` blocks. Use inline code
to show the literal syntax.

Use a `mermaid` fence for a diagram. PDFit also recognizes common diagram
headers such as `flowchart TD` in code blocks without a language label.

```mermaid
flowchart TD
  A["Input<br/>vector"] --> B["Output"]
```

PDFit draws the diagram locally. Scroll sideways inside a wide diagram or
equation. If rendering fails, the source stays visible. Published posts
and replies show the alt text of Markdown images. Attached images and
locally drawn diagrams still appear.

### Comment quizzes

Select **Add quiz** while creating or editing a post. The text area becomes the
question. Enter two to six different choices and mark the correct one. Each
choice can carry its own note, and the common explanation is shown when a choice
has none. Rows you leave empty are dropped.

In the list, pick a choice to see whether it is right and read the note.
**Try again** clears the answer. Answers are not saved. **Remove quiz** in the
editor turns the post back into a plain comment.

Posts copied from Neuron Robo show a robot icon. See
[Neuron Robo](book-bot.md#saving-a-line-to-comments).

## Book clips

The paperclip at the right of a cover card's filename shows the saved clip count
in Free. It shows **0** in blue-gray and uses yellow for books with clips. Ten or
more clips display **9+**. The tooltip gives the exact count. Select the icon to
open that book's clips as a grid.
**Date added** shows the newest captures first. **Page order** shows
lower page numbers first, with newest captures first within a page.
Both the book grid and **My clips** use the same [clip card](../src/front/components/clips/ClipCard.tsx#ClipCard)
and [detail dialog](../src/front/components/clips/ClipDetailDialog.tsx#ClipDetailDialog).

Edit the memo below the capture, then select **Save**. **Reset** restores the last
saved text, and saving an empty memo clears it. The header opens OCR in its own
dialog, deletes the clip, or opens the captured page in the viewer.

## Page text popup

In Free, select **OCR** in the viewer toolbar. Drag the grip next to the **OCR** heading
to move the popup, or use the lower-right handle to resize it. The browser remembers the
geometry for each book. The minimum is 340 × 280 CSS pixels, bounded by the viewport.

The **OCR** tab shows the original text and its read-aloud script. The
[Summary tab](../../../apps/pdfit/docs/usage.md#summarize-the-current-page)
shows the saved summary one sentence per line. Playback prepares one page ahead,
keeps saved edits and stops at the first page that lacks the required OCR.
Switching tabs cancels playback,
script preparation and requests for the next page.

The OCR header has icons to copy Markdown, edit text, and delete the saved OCR result.
Select the **p.115** button to jump to that page in the viewer. The arrows browse OCR
results independently. The link icon follows the viewer’s page, and it starts off each
time you open the popup. Refresh checks for a saved result. Choose **Scan page** when
there is no saved text. The close button’s right inset is 5 CSS pixels.

The [popup](../src/front/components/PageOcrDialog.tsx#PageOcrPopup) displays the OCR Markdown
and the read-aloud script in one scroll area. Use the pencil in the header to edit the
Markdown. The pencil beside the script edits its lines. The left footer icon controls
playback. See the [Free read-aloud guide](../../../apps/pdfit/docs/usage.md#read-the-page-aloud)
for the line controls and cache colors.

## Viewer toolbar

The title bar groups the tools on the right. The slider and page number field sit below it. Focus the page number field and roll the wheel up to increase the number or down to decrease it. The viewer goes to that page immediately. In two-page view, each step moves one spread. Click outside the field to resume scrolling the document. On phones the upper-right menu contains the title and tools. Swipe to change pages. The slider and left toolbar are hidden.

Open **Display** to choose one or two pages, switch continuous scrolling on or off, fit the page to the width or height, or enter a zoom percentage.

Select **Move canvas** on the left toolbar, then drag the PDF in any direction.
The buttons that appear beside it reset the position or align the outer edge
of the current page or spread with the chosen side of the viewer. Left and right
alignment keep the vertical position. Turn the tool off to select text or draw
at the new position. Opening a different document starts with its default alignment.

In the two-page layout, the **표지 따로 보기** toggle next to the layout buttons
switches the pairing at any time. Off shows (1,2), (3,4), and so on. On shows the cover
alone, then (2,3), (4,5), and so on. The current page stays in view. Switching back
returns to the original pair. The browser remembers the choice.

태블릿에서 연속 스크롤을 끈 경우, 문서를 왼쪽 또는 위로 밀면 다음
페이지(두 페이지 보기에서는 다음 묶음), 오른쪽 또는 아래로 밀면 이전 페이지로 이동합니다.
확대해서 페이지 내부가 스크롤되는 경우에는 밀어서 문서 내부를 먼저 이동하고,
끝까지 이동한 다음 다시 밀거나 상단 화살표로 페이지를 바꿀 수 있습니다.
저장된 두 페이지 보기를 태블릿에서 열 때는
화면 가로·세로 크기에 맞게 시작 배율을 계산하고 PC의 저장 배율은 유지합니다.

## 페이지 즐겨찾기

서재 PDF를 열고 각 페이지 오른쪽 위의 별을 누르면 해당 쪽을 즐겨찾기에 추가한다. 다시 누르면 해제된다. 같은 계정으로 책을 다시 열면 저장한 별이 보인다. 서재에서 책에 붙인 별과는 별개다.

별에 마우스를 올리면 아래에 팔레트가 나타난다. 터치 화면이나 이미 별을 붙인 쪽에서는 팔레트가 바로 보인다. 팔레트를 눌러 주황, 빨강, 초록, 파랑, 보라, 분홍 중 하나를 고르면 별과 상단 슬라이더 한가운데의 작은 별, 오른쪽 스크롤바의 가로선이 같은 색으로 바뀐다. 색을 고르지 않은 별은 주황색이다.

페이지 이동 화살표 바깥쪽에서 별 안에 화살표가 있는 버튼을 누르면 그 방향에서 가장 가까운 즐겨찾기로 이동한다. 갈 곳이 없으면 버튼이 흐리게 표시되고 눌리지 않는다.

두 쪽 보기에서는 한 쌍이 슬라이더 한 칸이다. 두 쪽의 별 색이 다르면 슬라이더 한 칸에 두 색이 나란히 보인다. 즐겨찾기로 이동할 때는 현재 펼친 두 쪽을 건너뛴다. 페이지를 삽입하거나 삭제하면 즐겨찾기도 원래 쪽을 따라간다. 삭제한 쪽의 별은 사라진다.

슬라이더의 선 위아래에는 클립, 스티커, 코멘트, 그 밖의 주석이 작은 아이콘으로 보인다. 쪽 번호순으로 첫 아이콘은 위에, 다음은 아래에 놓인다. 같은 쪽에 같은 종류가 여럿이면 하나만 표시한다. 아이콘이 가까워서 옆으로 벌어진 경우에도 짧은 선 끝은 해당 쪽을 가리킨다.

슬라이더 왼쪽의 눈을 끄면 상단에는 회색 선과 즐겨찾기 별만 남는다. 오른쪽 스크롤바에서는 즐겨찾기 가로선을 포함해 모든 색상 막대가 사라진다. 두 곳 모두 손잡이로 쪽을 옮길 수 있다. 눈을 다시 누르면 아이콘과 색상이 돌아온다.

처음 여는 책은 눈이 켜져 있다. PDFit은 계정마다 책별로 마지막 선택을 기억한다. 한 책에서 눈을 꺼도 다른 책이나 다른 계정에는 영향을 주지 않는다.

슬라이더와 오른쪽 스크롤바는 [OCR과 낭독 진행 상황](#page-scrollbar)을 같은 색으로 표시한다. 두 쪽 보기에서도 각 쪽의 색을 따로 확인할 수 있다.

## 스캔과 함께 낭독 대본 만들기

설정의 **AI 서버**에서 OCR 후보에 `pdfit-ocr-layout`을 등록하고 **기본 OCR 모델**로 선택한다. 이 모델을 제공하는 서버가 있어야 한다. 서버는 OCR 원문과 글의 종류, 위치를 `pdfit-ocr-layout-v1` 형식으로 돌려준다.

이미지로 스캔한 쪽은 업로드 후 자동 스캔, 책 전체 스캔, 한 쪽 스캔 모두 한 번의 인식으로 원문과 낭독 대본을 함께 저장한다. 검색과 **Text** 탭에는 코드와 그림 설명도 남는다. **낭독** 탭에서는 문단과 목록을 골라 코드, 그림 설명, 깨진 영문 병기 등을 거른다. 별도의 낭독 모델을 호출하지 않는다. 음성은 재생할 때 만든다.

글자가 잘못 인식되거나 설명이 제목이나 표로 분류되면 대본에 오독이나 누락이 남을 수 있다. **낭독** 탭에서 문장을 확인하고 고칠 수 있다. 다시 스캔해 원문이 같으면 저장한 대본을 유지한다. 원문을 편집하면 이전 대본과 음성을 무효화한다.

기존 스캔을 일괄 변경하지 않는다. PDF에 내장된 텍스트나 예전 스캔에 대본이 없으면 **낭독 대본 만들기**로 저장된 글에서 문장을 추린다. 이때는 문단 위치를 알 수 없어 그림 설명이나 코드가 섞일 수 있다. 빈 쪽은 건너뛴다.

## Page scrollbar

뷰어 오른쪽 스크롤바에 마우스를 올리거나 손가락을 대면 폭이 8px에서 24px로 늘어난다. 막대를 누르거나 끌면 그 위치의 페이지가 열린다. 키보드로 초점을 옮긴 뒤 방향키, Page Up, Page Down, Home, End로도 이동한다.

왼쪽부터 주황색은 클립, 청록색은 코멘트, 파란색은 주석이 있는 페이지다. Free 로컬 서재에서는 맨 오른쪽 선 하나에 각 쪽의 OCR부터 음성 생성까지 진행 상황을 표시한다.

**Pages** 창의 쪽 번호와 슬라이더, 스크롤바는 같은 색을 쓴다. 범례는 미스캔, 큐, 스캔중, 없음, 완료, 낭독준비, 음성준비 순이다. **없음**은 스캔해도 글자가 없거나 사용자가 빈 결과로 표시한 쪽이다. **완료**는 본문을 저장한 쪽으로 녹색이다.

**낭독준비**에는 두 가지 색이 있다. 대본만 있으면 분홍색, 일부 문장의 음성도 있으면 주황색이다. 현재 설정으로 모든 문장의 음성을 만들면 하늘색인 **음성준비**로 바뀐다. 쪽 번호나 스크롤바에 마우스를 올리면 음성이 있는 문장 수와 전체 문장 수가 함께 뜬다. [PageScrollbar](../src/front/components/PdfGpuViewer/PageScrollbar.tsx)

## Automatic PDF classification

Choose **AI auto tagging** on a PDF row, in its cover info overlay, or in its **Manage tags** dialog where available. PDFit checks explicit document-format suffixes first. For example, `AI교육 제안서.pdf` receives `제안서`. Other controlled document tags include `보고서`, `기획서`, `논문`, `매뉴얼`, and `발표자료`. Ambiguous filenames continue through the book-category path. Re-running automatic classification on one file replaces its previous controlled category and preserves user-defined tags.

Classifying one book takes tens of seconds to minutes and locks that book's tag controls. Up to `AUTO_TAG_CONCURRENCY` (4) books classify at once. At that limit, the remaining sparkle actions grey out. Clearing a folder's tags waits for active book tag operations to finish.

For titles without a document-format suffix, the zero-configuration path first uses deterministic high-signal title rules. Unknown titles are checked against public YES24 product categories with an exact-enough title match. Set `YES24_API_KEY` to use the official YES24 Goods API instead. If no book record can be matched, PDFit checks up to three informative title terms against exact Wikidata entity labels or aliases and maps an unambiguous subject description to an existing category. It never treats a merely related entity or a search-result title as proof. There is no Kyobo integration. When no source provides reliable evidence, classification fails instead of assigning a generic or fabricated tag.

When an AI server is available, the model chooses the tags. Without a YES24 key, PDFit reads the matched book's public YES24 detail page and gives the model the description (cut to 2,000 characters), the table of contents (cut to 6,000) and the genre path, with the library's existing tag names. The model returns 4 to 6 tags (`AUTOMATIC_TAG_MIN`/`AUTOMATIC_TAG_MAX`, prompt `AUTOMATIC_TAG_SYSTEM_PROMPT`): first the single deepest category from `BOOKSTORE_TAG_TAXONOMY`, then subject tags (technologies, methods, themes) taken from the description and contents. A subject tag reuses an existing library tag's spelling, also when the model wrote a spacing or case variant (`selectAutomaticTags`). Subject tags never repeat the title, the category, or another controlled category. Re-running replaces only the old controlled category; subject tags from an earlier run stay. With `YES24_API_KEY`, the official Goods API detail is given to the model instead. If no book matches, the model sees the title alone.

A run either writes the full set of tags or writes nothing. The route requires `AUTOMATIC_TAG_MIN` tags (one controlled category plus subject tags); a run that returns fewer — because the AI request failed, the answer had no category, or no source named enough subjects — leaves every tag on that book untouched and is reported as a failure. The only exception is the document-format path, where the filename suffix decides the single tag deterministically. The single-book route answers `422` for a shortfall and the folder route marks that book `retryable: false`, so the client reports it instead of re-running a classification that costs tens of seconds and would answer the same way. Writing is per book and reverts its own partial writes, so a storage failure halfway through one book's tags leaves that book exactly as it was while the other books in the same request still get theirs.

Because a shortfall is a failure rather than a silently stored category, the deterministic fallback also reads the bookstore description and table of contents: it takes the category from the genre path and subject tags from the library's existing tag names that literally occur in that text (`subjectTagsFromText`), never from guessing. A Korean name matches as a substring; a Latin-script name needs word boundaries, so `AI` does not match inside `explain`. The genre path is judged from its deepest segment first, because a bookstore path starts with the broadest heading — judging `IT 모바일 > 인공지능 > 인공지능 일반` as one string collapsed every technology book to `소프트웨어`.

The optional environment endpoint comes from `SERVICE_AI_BASE_URL`, `SERVICE_AI_MODEL`, and `SERVICE_AI_API_KEY`. Set all three to use that endpoint and its 20-minute default. Free uses the default LLM from Settings when an LLM is selected there or the environment endpoint is absent. It uses the selected server's deadline and sends `reasoning_effort: "low"` to limit deliberation on the short tag prompt. Settings changes apply to new requests without a restart. If no model endpoint is available, the built-in classifier and genre rules supply the tags.

Each tag receives a stable, high-contrast color derived from its name. New colors avoid all colors already assigned in the library, and duplicate legacy colors are repaired in tag summaries so existing tags are visually distinct without requiring users to delete and recreate them.

The sidebar lists every tag in Unicode (UTF-16 code unit) order of its name, with no locale collation and no taxonomy grouping: digits, then uppercase Latin, then lowercase Latin, then Hangul (e.g. `3D그래픽`, `AI`, `API`, `AWS`, `Android`, `C++`, `CSS`, `C언어`, `데이터베이스`, `마케팅`, `프로그래밍`). Each row starts with an outlined tag icon in the tag's color instead of a `#` character; the name itself carries no prefix. It does not insert headings, separators, or extra spacing; each tag remains selectable and draggable.
Its folder count is the number of PDFs (`PDF 56`), while the tag count displays only the number of tag-to-PDF assignments (`55`); the tooltip explains the count. A PDF can have zero or multiple tags, so these numbers are not expected to match.

The paid document-info lookup can be stopped with **검색 중단** or by closing the dialog. Closing aborts the in-flight request; an unresponsive lookup times out after 30 seconds without applying a late result. For paid accounts, visible cover cards also queue background public-book lookups, with at most two running simultaneously. Matching ignores spaces and punctuation and tolerates a trailing edition note, but rejects unrelated titles and document-format filenames. A verified book cover is linked automatically; an uploaded cover is never replaced. Lookups that find no reliable match are cached briefly to avoid repeating public searches on every refresh.

The folder toolbar can clear every tag assignment in the current folder without deleting PDFs or tag assignments in other folders. The browser sends one folder-level request, the server performs one database deletion, and the local cache updates in one transaction. Tag operation notifications use one neutral dark surface; only the compact status icon retains a semantic success or error accent.

현재 보고 있는 태그를 삭제하거나 전체 태그를 초기화하면 삭제된 태그의
빈 화면을 남기지 않고 기본 문서 목록으로 돌아갑니다.
