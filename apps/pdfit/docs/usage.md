# Usage

```text
npm run build
npm run deploy:standalone
npm run verify:pdfit
```

## AI servers and models

In **Settings → AI servers**, enter the base URL that PDFit can reach and any
headers the provider requires. Select **OpenAI compatible** for a server that
implements the OpenAI-style routes used by the models you register. Image and
speech servers can have separate URLs, and a gateway can serve several roles
through one URL.

Use the add button for each model role and enter the name the server expects.
Choose the default LLM, embedding, OCR, TTS, and image generation models above
the server list. Each menu lists the candidates for its role across all registered
servers. Clear a selection or choose a replacement before removing its model or server.

New OCR model calls and read-aloud requests use the current selections. The TTS
candidate carries the voice ID. Leave it empty to send `alloy`. Existing OCR
results can still be opened. PDFit copies the previous OCR and TTS choices into
the defaults on the first upgrade. Choose the image generation model for
ComicAI in the same settings tab. [Study comics](study-comics.md#comicai-연결과-세트-선택)

Enable
Matryoshka (MRL) only when the model supports using fewer dimensions for the
search index. You can update the MRL checkbox without changing the dimensions.
To edit settings that affect the active index, choose another default embedding
model or clear the selection before saving.

## MCP tools in the viewer

Open **Settings → MCP** next to **AI Servers**. Add a Streamable HTTP
endpoint and an optional Bearer token. Select the tools Bot2 may call
automatically. Each call sends its arguments to that server. Turn off the
server to pause all calls without losing your selections. See the
[MCP setup guide](viewer-mcp.md) for access and refresh rules.

## Local library folders

In the local, USB, or SMB library, use **Create folder** in the sidebar to add a top-level folder. Open that folder and use **Create folder** in its header to add a subfolder. The subfolder appears under its parent in the sidebar and in the parent's folder list. Open it from either place. Select the parent's name in the subfolder header to go back.

PDFit indexes PDFs in the library root, in top-level folders, and one level below them. Each folder's document count includes the PDFs stored directly in that folder. [Folder API](api.md#server-routes)

## Google Drive folders

Choose **Add Drive** in the Google Drive section, then select **Connect Google account**.
Complete Google consent in the new tab and return to PDFit. Browse the account's
folders or paste a Drive folder link. Repeat for more folders or Google accounts.
PDFit records the folder tree and PDF details in PostgreSQL when you register a
folder. Folders added before this feature are indexed the first time you open
them. Each connected account appears below **Folders** as a separate section.
Select the account row to expand or collapse its folders. **Add Drive folder**
opens the registration form for that account, and **Manage Drive** opens its
account settings, where you can also connect another account.

If the account has a single registered folder with subfolders, the subfolders
appear directly under the account. The open-folder button on the account row
opens the registered folder itself. If the account has several registered
folders, each has its own row. Use the arrow at the end of a folder row to see
its children. The sidebar indents each subfolder one more step. For deeper
folders, use the list in the opened folder.

Browsing uses the saved list. Select **Refresh** inside a folder to sync
that folder and its subfolders and update the sidebar. If Drive returns an
incomplete list, PDFit keeps the saved list.
[Sidebar source](../src/front/pages/drive/DriveLibrary.tsx#DriveSidebarFolders)

The connection belongs to the browser and the PDFit address used during setup.
Connect again from another browser or after clearing that site's cookies.
**Remove from PDFit** detaches a folder. **Disconnect account** also detaches its
folders. Both actions leave the original Drive files intact.

Drive folders share the library's list and cover layouts. PDFit renders the first
page when its cover comes into view and stores the JPEG under the account's
`drive-thumbnails` directory on the PDFit host. Use **Use a real book cover**
to search for a cover, upload or paste an image, or restore the first page.
The chosen cover is saved on the PDFit host.

Use **Manage tags** on a Drive card to pick an existing library tag or create
one. The sidebar and tag index show local and Drive books under the same
tag. Rename, color, and icon changes apply to both. Use the star or **Comments**
on a card, or select **Clips** in the viewer to capture part of a page.
The Drive management page, under **Add Drive**, opens the tag index and
lists **Favorites** and **My clips** across your connected Drive folders.

PDFit saves favorites, tags, comments and clip images in PostgreSQL. The Google
account and Drive file ID identify each book, so renaming a PDF in Drive keeps
its saved data. Disconnecting the Google account removes those records from
PDFit. The viewer reads the Drive original and offers **Download document**.
Page editing and library-wide content indexing use the local library.

Free contacts the hosted OAuth bridge at `PDFIT_FREE_DRIVE_BRIDGE_ORIGIN`
(`https://pdfitdrive.neurondev.net` by default). When you open or download a PDF,
Free checks that it still belongs to the registered folder and streams it from
Google. If the file is missing or has moved outside the folder, Free removes
that file from the saved list. If Google revokes
the connection, sign back in with the same account to keep its registered folders.
Use Free on a trusted LAN or serve it through HTTPS.

[Drive connection test plan](../tests/plans/free-drive-20261202.md)

## Microphone

Open **Settings → Microphone**, select a device and allow the browser to test it. PDFit saves the selection for this account in this browser.

## Home and library tools

On the [home page](../../../packages/pdfit/src/front/pages/HomePage.tsx), open
the library or browse by topic in the tag index. The feature tabs cover the
library, reading and page edits, clips and notes, OCR and translation, search and
AI, and Google Drive. Each tab shows a screenshot from a sample library. The
reading and Drive tabs also have a **Play demo GIF** button. The address records
the selected tab when you reload or share the page.
Use **Untagged** to find documents without tags, or **Favorites** for frequent reads.
If the library list fails to load, use **Retry**.

**Set up AI servers** opens Settings from the OCR and AI tabs. Connect the vision
model for AI scanning, a language model for translation and Bot2, and an embedding
model for search by meaning. The clips tab links to the library-wide clip collection.
The Drive tab links to **Manage Drive**, where you connect a Google account and
add a folder to the sidebar. PDFs in a Drive folder open with read-only access.

**Recently added** (신규등록) is fixed at the top of **Folders**. It shows up
to 30 books from across the library, newest registrations first, in list or
cover view. Use **Refresh** to include PDFs copied directly to the library.

Use **Create folder** in **Folders** to add a directory. PDFit selects it in
the sidebar as soon as the server confirms creation and scrolls the row into
view if needed. Folder names appear as saved in the sidebar, folder page,
move dialog, document list, clip collection, and viewer in every interface language.

## npm installation

Requirements: Node.js 20 or newer with npm, and Docker Desktop (or Docker Engine) with Compose. Install the released launcher from GitHub:

```bash
npm install https://github.com/hikaMaeng/PDFit.git#v0.4.8
npx pdfit
```

The launcher checks Docker, asks for the host folder containing PDFs, runs the official build/Compose deployment, mounts that folder at `/app/data/books`, and opens `http://127.0.0.1:15203` (`PDFIT_STANDALONE_PORT`) with the platform browser launcher; `--no-open` skips the browser. It supports Windows, macOS, and Linux. Pass a folder as `npx pdfit /path/to/pdfs` to skip the prompt. Replace `v0.4.8` with another release tag when needed; `npx pdfit --help` shows the syntax.

The launcher runs `npm run deploy:standalone` with `PDFIT_BOOKS_SOURCE` set to the chosen folder and `PDFIT_BOOKS_SUBPATH` empty. It publishes one port on `127.0.0.1`. If a reverse proxy fronts PDFit, configure its upstream to reach that same port.

For source development, clone the repository and run `npm install` and `npm run deploy:standalone` from the repository root.

Open `http://127.0.0.1:15203` (or `PDFIT_STANDALONE_PORT`). The selected host folder is mounted at `/app/data/books` and is the library root, so PDFs already in that directory are visible immediately; folders created in PDFit are real directories below the mounted root.

Use `/settings` for AI server configuration. The URL is the OpenAI-compatible base that ends before `/chat/completions`. For LM Studio or apibond on the Docker host at port 18180, use `http://host.docker.internal:18180/v1` or the host's LAN address. Automatic tag classification uses the default LLM unless an environment endpoint is configured. It gives the model the matched YES24 book's description, table of contents and genre path, and falls back to the YES24 genre rule when the model is unavailable or answers outside the category list. The globe icon at the upper left opens the language and light/dark dialog. Use `/viewer` for the dedicated viewer entry.

Under **Settings → AI Servers**, set **Concurrent AI requests** and **Timeout (min)** below each default model, then choose **Save** on the same row. Each role keeps its own whole-minute timeout, even when roles share a server or you select another model. The timer starts when the request leaves the queue and covers the full response. [Default AI model settings](api.md#기본-ai-모델)

## Manage a document's tags

Open **Manage tags** from a PDF card or list row. Pick an autocomplete option to
add it, or enter a new name and press Enter. The options fill four columns from
left to right before continuing on the next row. The three most recently added
tags appear under the input, newest first. Click one to apply it to the current
document. A recent tag you already applied to the document appears disabled.

## Edit a tag

In the sidebar, select a tag or point at its row, then choose the pencil button. The same button is available inside tag folders and on touch screens. Edit the name, choose a color or icon, and save. The tag keeps its PDF links and folder memberships. An existing tag name produces a conflict so you can choose a different name.

## Delete a tag

Use **Delete tag** on the [sidebar tag row](../../../packages/pdfit/src/front/layout/LNB.tsx#confirmDeleteItem) and confirm. If you are still viewing that tag when deletion succeeds, PDFit opens Home. If you have already switched pages, PDFit keeps that page. Documents without tags move into **Untagged**, and its sidebar count refreshes immediately.

## Tag folders

Use the pencil beside a tag folder to change its name or icon color. Use **Default color** to restore the theme color. The up and down arrows swap the folder with its neighbor. The library remembers the order after reload. [Tag folder controls](../../../packages/pdfit/docs/usage.md#tag-folders)

Drag a tag onto the folder title or anywhere in its expanded body, including the empty area and existing tag rows. An ungrouped tag has a **Move to tag folder** button beside **Delete tag**. Open the folder menu and pick a destination. The tag appears inside that folder and leaves the ungrouped list. Use **Remove from tag folder** to remove a membership.

## Cover view

Drag a book's cover or title onto a tag in the left sidebar to add it. You can also drag the grip at the top of a book card with a mouse, finger, or pen. On narrow screens the sidebar opens as you drag. Hold over a collapsed tag folder to open it, then release on the tag. The new tag appears on the book, and a tagged book leaves the Untagged list.

Drag a sidebar tag by its name onto a tag folder's heading or body. On a touchscreen, press and hold the name before dragging. If the tag already belongs to a folder, this adds it to the destination as well.

Hover over a cover or open **Show document info** to find **AI auto tagging** after the book's tags. The button uses **AI auto tagging** (`AI 자동 태그` in Korean). Its progress indicator distinguishes waiting in the AI queue from waiting for the model response. The three-dot **File actions** menu contains **Rename file**, **Move to another folder**, and **Delete**. A rename changes the PDF's actual filename and keeps its tags, clips, reading state, and comments. If you omit the extension, PDFit adds it.

Select **Comments** at the bottom left of a card to open that book's board. Choose **New comment** to post a memo. Each page shows up to five full posts, newest first. Scroll the body when posts exceed the available height. The heading and page controls stay in view as the window resizes. Each post has its own edit and delete controls. **View bookmarks** in the title row opens the book's separate clip collection.

In cover and list views, the speech bubble shows the comment count inside its outline. A gray **0** means the board is empty. A gold number means it has posts. For **9+**, hover over the bubble to see the exact count of ten or more.

A folder page lists PDFs by filename in Unicode code-point order after NFC normalization. Digits come first, followed by Latin capitals, lowercase, and Hangul. Use the toolbar to switch between list and cover views in folders, tags, and title search. The browser remembers the selected view under `pdfit.library.view`.

In list view, each row starts with the cover. In the filename column, select the star to change favorites or the pencil to rename the PDF. The next line shows each tag with its saved icon, followed by **AI auto tagging** when available and **Manage tags**. The file size is followed by **Comments**, **View bookmarks**, **Use a real book cover** where supported, **Move to another folder**, and **Delete**. On phones, the file actions sit below the filename and file size. The folder toolbar shows the document count and switches between list and cover views. Use the controls on each book to tag, move, or delete it.

Cover view shows a card grid. Open the card's information overlay for the last-opened time and, where supported, document info. Free uses the same server-rendered JPEG in both views. The hourly thumbnail task renders PDFs that need a new thumbnail, stores it in `/app/data/thumbnails`, and prioritizes missing covers requested by visible rows or cards.

### Bookstore links

In the Free library, hover over a cover or open its information overlay. The icons below the file size open matching YES24 and Kyobo Book Centre product pages in new tabs. A dashed outline means the store still needs to be checked. A gray icon means the store was checked and no matching title was found.

Select **Edit bookstore links** beside the icons to paste a product page URL for either store. Clear a field and save to remove its link. Edits apply to that book and take precedence over automatic results.

Free queues newly indexed PDF titles as soon as registration commits. Opening the overlay queues older PDFs without a lookup. It sends the filename without the PDF extension to the stores and compares the returned titles. Results are stored by filename in PostgreSQL. The shared background worker pool runs two tasks at a time by default. A failed store request is eligible for retry after five minutes.

[Queue and route](../../../packages/pdfit/src/server/bookstore-links/service.ts) · [Acceptance test](../tests/plans/bookstore-links-20261207.md)

In cover view, select **Use a real book cover** below the thumbnail. In list view, look for the same button next to **View bookmarks**. You can open the dialog even while PDFit loads saved covers or if that request times out.

The dialog searches YES24 and Open Library for the filename without `.pdf`. The title can be edited and searched again. Candidates appear as sources respond and are ordered by title match. Select any displayed candidate to cancel the remaining searches and apply it immediately. If applying fails, the displayed candidates remain available for retry. **Restore first page** appears once PDFit confirms the book has a saved cover. PDFit keeps the chosen cover after a PDF edit, file rename, move, or folder rename. Deleting a file or folder in PDFit removes its chosen covers. Another open tab picks up a changed cover when it becomes visible again.

## Viewer toolbar

On desktops and iPads, the title bar shows the folder, filename and tags on the left and the tools on the right. Each small icon precedes its caption. When space runs short, captions end in an ellipsis. Hover over a button to read its full name. The reading area starts directly below the page slider. A progress bar appears while the book loads.

On phones, tap the translucent menu button at the top right to see the title and tools. Tap the button again or tap the page to dismiss the menu. Swipe to turn pages. The page slider, page number controls and left toolbar are unavailable on phones.

Use the slider below the tools to jump through the book. The line is one pixel thick. You can click anywhere in the 24-pixel strip around it or drag the handle and release it at the page number shown above it. In two-page view, each step moves one spread. Select the eye on the left to hide clip, sticker, comment and drawing icons. The slider turns light gray and keeps its favorite stars. All colored bars disappear from the right scrollbar, including the lines for favorites. You can still drag either handle. Select the eye again to restore the icons and colors. PDFit remembers your choice for each book in your account. New books start with the indicators on. The arrows and page number field sit at the right end of the slider. To jump to an exact page, type its number and press Enter.

When Free opens the whole file, it tries to preview the requested or saved page of a local-library PDF. This also applies to small PDFs. Use the regular page controls to read the preview and up to two pages on each side. A request outside those pages shows a waiting message and keeps the current image on screen until WebGPU is ready.

One-page and two-page views, continuous scrolling, fit controls, zoom, image adjustments, background colors, and canvas movement also work in the preview. A spread shows a loading message while its second image is pending. You can open the original download, comments, Bot, and saved clips while loading. Drawing, editing, text selection, clip capture, deskew, OCR, and translation require the full page. They become available when WebGPU draws the requested page from the same file revision. If preview preparation fails, the full viewer continues opening the PDF. [Preview acceptance test](../tests/plans/viewer-startup-preview-20261211.md)

The viewer uses PDFium and WebGPU. Open it over HTTPS or from `http://localhost` or `http://127.0.0.1` on the server PC. A plain HTTP LAN address can serve the library but cannot open the WebGPU viewer.

Open **Display** next to **Image** to choose **1 Page** or **2 Pages** and toggle continuous scrolling with **Scroll**. In two-page view, turn on **Cover** to show the first page on its own.

Choose **Fit Width** or **Fit Height**, use **Zoom −** or **Zoom +**, or enter a percentage and press Enter. The page updates while the dialog stays open. Drag the title bar to move the dialog. To close it, press Esc, click outside it, or use the close button.

Open **Image** and turn on **Deskew** to correct a slight tilt in a scan. New documents open with Deskew off. Switching it on or off keeps your place.

The toolbar uses English captions and shows tooltips in your interface language. Select **Text** for the current page’s text, summary, translation or read-aloud controls. **Scan** appears beside **Text** when pages still need scanning. **Pages** sits between **Index** and **Download** and stays available after the scan finishes.

Select **Comments** in the viewer toolbar to open the book's floating comment window. The book card and viewer share the same posts and images. [Comment attachments and window controls](../../../packages/pdfit/docs/usage.md#book-comments-markdown)

Comments, published posts, bot conversations and Neuron Robo use the same [Markdown syntax for page ranges, LaTeX and Mermaid](../../../packages/pdfit/docs/usage.md#page-ranges-formulas-and-diagrams). Existing posts pick up the formatting when you reopen them.

For a note that belongs to your library, open **Library comments** to the left of the study calendar. Drag the title bar to move the window or the lower-right corner to resize it. PDFit remembers the position and size. You can browse the library, open the librarian or check a book card while the window stays open. Press Escape inside the window to close it.

Choose **New comment**. You can leave the book and pages blank or select **Link a book** and enter page numbers separated by commas. Removing a book keeps its library comments and clears the book field.

Tell the librarian or the viewer bot “Summarize this and save it as a comment.” The librarian saves a library comment. The viewer bot writes to the open book. Both leave the comment unpublished.

**Clip** and **Book thumbnail** attach copies from the local library. They count toward the four images per comment, up to 3 MB each. **Quote a comment** inserts a copy of the text as a Markdown quote. For an image-only comment it copies the first image. Later changes to the source do not change these copies.

Open **Share & replies** on a saved comment. Select the access level and reply policy, then save. **Public** lets anyone with the link read the post. **Private** requires a PDFit account on this server. **Copy link** copies an address such as `https://pdfit.neurondev.net/post/<uuid>`. Edits, attachments, quotes and page references are visible there. Check the body for private links before publishing. Publication does not grant access to the PDF. Switching to **Unpublished** revokes the link. Publishing again creates a new address.

In **Library comments**, select **Published comments** to see your library and book posts together. The list includes Drive books connected in this browser. Choose **Latest** or **Oldest first** and use the page numbers to browse ten posts at a time. Each title comes from the first line of the comment or, for an image alone, the attachment name. Select the title to open the post. A key marks private posts. Older posts without a publication date show **Written** and sort by the original comment date.

Each successful page load counts as one view, including your own visits. Refreshing replies leaves the count unchanged. Refresh the list to see the latest counts. **Unpublish** or switching a published comment to **Unpublished** removes its link, replies and view count. The original comment and attachments stay in the library or book.

On the shared page, the address below the PDFit logo shows only `…/<uuid>`. Select **Copy link** beside it to copy the full URL. If the browser blocks clipboard access, copy the URL from the prompt.

The three buttons at the top right let you follow your system theme or choose light or dark mode. Shared pages follow the system by default. Your browser remembers a manual choice across posts. Select **Use system theme** to resume automatic changes. The library and viewer keep their own settings.

Choose **No replies**, **Anyone** or **Signed-in users only**. Private posts always require sign-in. The author can read and delete replies from the original comment. Turning replies off hides earlier replies on the post and keeps them for the author. A reply holds up to 2,000 characters. Each comment accepts up to 15 replies per minute and holds up to 500 replies.

Open **Search** to the left of **Contents** and enter a term. Use the tabs to search this book's contents, indexed pages, clips, or comments. Select a result to jump to its page or open the matching clip or comment. [Search scopes and indexing](../../../packages/pdfit/docs/content-search.md#search-in-the-viewer)

The annotation tool palette and clip list float above the full-width PDF. Use the chevron at the top of the palette to collapse or expand the tools. The browser remembers both panel positions.

Hold **Ctrl** over the PDF and roll the wheel up to zoom in or down to zoom out. One tick changes the zoom by 2 percentage points. Keep rolling in the same direction, with at most 100 ms between ticks, to take larger steps. For example, three quick ticks take you from 100% to 102%, 105%, then 109%.

Each step grows by one percentage point up to 15. Reverse the wheel to slow down. A 13-point step up becomes a 12-point step down, then 11, and so on down to 2. Keep going to speed up again, or pause for more than 100 ms to start over at 2.

To move the PDF once, hold **Shift** and drag with the left mouse button. Release the mouse button to finish. The PDF stays where you dropped it. The selected tool and the **Move canvas** button stay unchanged throughout the drag.

On a touch screen, use **Select** or **Move canvas** and place two fingers on the PDF. Spread them to zoom in or pinch to zoom out. Slide both fingers together to move the page. You can do both at once. The text between your fingers follows their midpoint until you reach the edge of the canvas.

Lift both fingers before starting a new swipe. In **Select**, you can still scroll or turn pages with one finger and press and hold to select text. Finish an annotation or clip and return to **Select** before using two fingers.

For repeated moves, select **Move canvas** (the four-way arrow) on the left toolbar. The three buttons beside it reset the position or put the current page or spread against the left or right edge. Turn off **Move canvas** to select text or annotate in the new position.

Select **Clips** to open the document's clip list and enable area selection. Drag a rectangle within one page to save a clip. The button turns off when you release a valid selection, and the list stays open. Press the lit **Clips** button again to cancel before selecting, or use **Close** in the list header to dismiss the list.

Open **Image** for live page color adjustments. Choose **Night**, **Grayscale**, or **High contrast**, or use the invert switch and the brightness, contrast, and saturation sliders. **Reset** restores the original display. Inversion is saved with the book's reading position. The other adjustments last for the current viewer session. Downloads and clips use the original PDF colors.

Under **Image → Background color**, choose one of 20 colors for the area around and between PDF pages. The default is dark gray. The browser remembers your choice across documents and reloads. Resetting the page colors leaves the background and Deskew setting unchanged.

## Edit PDF pages

Each page in the local library viewer has five small buttons along its lower-right edge. They stay translucent until hovered or focused and work on touch. In a spread, each set of buttons edits its own page.

Use **Insert page** to add a blank page or an image before or after the selected page. **Delete page** asks you to confirm. The two rotate buttons apply a quarter turn immediately. **Replace with image** accepts a JPEG, PNG, or WebP from a file picker or the clipboard. The dialog shows the image before you save.

Edits overwrite the original PDF at its library path. The editor supports PDFs up to 256 MiB and images up to 20 MiB. Signed and encrypted PDFs require a different workflow. A PDF must keep at least one page. When you delete a page, saved clips from it remain in the clip collection with a deleted-page label.

## Book index

Open **Index** beside **Contents**. Choose **Paste OCR text**, paste the text from the book’s index, and select **Organize**. The preview joins repeated keywords and expands ranges such as `19–21` into page links. Open **Lines to review** to see text that could not be matched to a page. If OCR mixed the columns, paste one column at a time. Each import adds to the draft.

Set **PDF page for book page 1** to the PDF page where the printed numbering begins. If printed page 1 is PDF page 7, the link for printed page 45 opens PDF page 51. The preview updates at once. References outside the PDF remain visible and disabled.

Use **Edit** to add a keyword, change its name or original page numbers, or delete it. **Save** keeps the keywords and page mapping with the book. Select a page link to jump to that page. On phones, the index closes so you can read the page. On larger screens it stays open.

The buttons below the title bar stay in place as the index scrolls. Select **#**, **a–z**, or **가–하** to jump to a section. Korean tense initials share their base section, so **가** also includes words beginning with **ㄲ**. The list shows every match, and search disables buttons for sections with no matches.

## Select text on a page

Drag across the text to select and copy it. On a touch screen, press and
hold a word to select it, then choose **Copy text**. Drag a blank area to
pan. Text selection starts enabled when a PDF opens. Choose a tool from the left
toolbar to clear the selection and use that tool. Press the same tool
again to return to text selection.

The viewer uses embedded PDF text when available. For scans it reads the
visible page with Korean and English OCR in the browser. The scan may take
a moment on the first page. Copying Korean prose joins OCR fragments that
belong to the same word and removes line breaks caused by wrapping. Pages
with multiple columns or tables can copy in a different reading order.

## Viewer popups

On phones, each popup fills the screen. Scroll the middle to read more. The title and any bottom controls stay in place. If a second popup opens, close it to return to the first one. Selecting a page in **Contents** or **Index** closes the popup. Rotation between portrait and landscape keeps the full-screen layout. The phone layout leaves your desktop window positions unchanged.

### Floating windows on larger screens

When floating windows overlap, press the title bar of the window you want to bring to the front. You can press the title itself or an empty part of the bar. The other windows keep their order. A newly opened window starts in front.

Drag anywhere on a popup or panel's title bar with a mouse or finger, including the title text and the space around it. The buttons in the bar still respond to clicks and taps. To move with the keyboard, focus the title bar and use the arrow keys. Hold Shift for larger steps. You can drag a window past either side or below the screen. A 20 × 20 pixel square of its upper-left or upper-right corner remains visible. Drag that corner to bring the window back.

An open popup can receive changes made in another tab. For example, a clip editor keeps the comment you are typing while showing a newly saved border color. Comments, Contents, Index, and page OCR keep your draft during a refresh. Close or cancel editing to see the latest saved data.

Use **Refresh** in a popup's title bar to read the latest saved data for that book or page. The button also works in search results, scan status, clips, translation, file information, and annotation style. Wait for a save to finish if the button is disabled.

Comments, page OCR, Contents, and Index keep the viewer usable while they are open. Drag the lower-right corner to resize them or focus it and use the arrow keys. Close with the upper-right X or press Escape while the popup has focus. The browser remembers their positions and sizes for each book. These windows fit temporarily when the viewport shrinks and return to their saved geometry when there is room again. Download, scan, file information, clip editing, and settings popups open at their usual positions each time.

Use the small and large **F** buttons at the top right of the text area to decrease or increase the text size by 1 px. Comments, clip memos, translation results, and OCR start at 14 px and can go from 10 to 32 px. The browser remembers the size for each book and popup type. Page OCR and clip OCR use the same OCR size for that book.

While a PDF stays open, reopening **Contents** returns to where you last scrolled in its list.

## Closing a viewer

Closing the tab, returning to the library or opening a different document in the same viewer cancels that viewer's pending AI requests. These include Bot2, Neuron Robo, translations, summaries, narration, semantic searches, automatic tags and comic generation. PDFit asks ComicAI to cancel submitted jobs and pauses a study batch started or resumed from the viewer. A shared generation continues while another viewer still needs it.

Page, document and clip OCR continue, including OCR already requested for the next page of narration. Switching tabs or closing a popup keeps the viewer open. Closing a viewer preserves saved results and reading progress.

## Bot2

Choose **Bot2** to chat about the current book or to ask for work in the library. See [Bot2](../../../packages/pdfit-bot2/README.md). The blue robot in the viewer is [Neuron Robo](../../../packages/pdfit/docs/book-bot.md).

## Table of contents

The contents button opens the saved outline, if present. For a fresh outline, PDFit reads the PDF bookmarks first. If the bookmarks have no usable chapter links, PDFit looks for a YES24 listing by ISBN or filename. Entries appear as soon as their titles are available. Click a linked entry to go to that page while keeping the dialog open.

Select **View log** next to **Regenerate** to see the steps in a panel over the bottom of the contents list. Select **View log** again or press **Escape** to close the panel.

In an editable outline, select **Set to current page** beside a row to assign the page shown in the viewer toolbar. This also works for **No page** entries. The reader stays on the same page, and the row updates in the open dialog after the save succeeds. If the save fails, the row keeps its previous destination and the dialog shows an error. Select the icon again to retry.

If an entry has no verified destination, it shows **No page**. A later read or save failure leaves the entries already found available in the viewer. Use **Retry** if a read fails before finding any entries.

For a library book, choose **Build from text** and paste a table of contents copied from the PDF, OCR, or a bookstore listing. **Extract entries** reads the chapter numbers and printed pages, then compares them with the PDF. You can stop the page check and keep the entries found so far. For a scanned PDF with a consistent page offset, enter the printed number and PDF page number for the same page to fill unlinked entries. **Review and save** opens the editor with the extracted entries. Check the titles and destinations and then select **Save**.

A finished automatic read with a verified destination is saved in the database. **Regenerate** repeats the PDF and YES24 lookup and can replace an older saved numeric outline. A title-only or interrupted attempt keeps an existing usable outline. **Edit outline** lets you add or remove entries and change titles, pages, and levels. **Delete outline** asks for confirmation and keeps the outline empty on later opens.

These actions change the viewer’s outline in the database. If a PDF is replaced, moved, or removed, its saved outline is discarded. Sample books support reading and regenerating the embedded outline during the session.

## Page translation

Open **Text** and select **Translation** next to **Summary**. Choose the source and target languages at the top of the tab. PDFit saves both choices for this book on the server and defaults to English → Korean. The Translation tab follows page changes in the viewer. Use the arrows in the dialog to browse independently. Select the page number between the arrows to show that page in the viewer.

Choose **OCR** to use the saved page text. If the page has no text yet, select **Run OCR** first. **Manual input** opens a text box. Once the source is ready, select **Translate**. The default LLM from **Settings → AI Servers** receives the source and streams the Markdown translation below the controls.

Select **Edit** on the right to change the result or start with a blank result. The lower area becomes a Markdown editor. **Done** saves the result for this page. **Cancel** discards the draft.

PDFit reopens each page with its last saved translation and source selection. If the source was manual, it also restores the original text. Clearing OCR leaves the saved translation visible. A new translation replaces it when the model finishes and the server saves the result. [Translation API](../../../packages/pdfit/docs/api.md#page-translation-local-runtime)

## Clip and page text (OCR)

A saved clip is read in the background. The text comes from the PDF itself when the clip covers real text. Many scanned books carry an invisible OCR layer that can contain split words or stray characters. When the layer looks damaged or is missing, PDFit renders the clip area at up to 4x and sends it to the default OCR model. In **My clips** the card shows a badge while the text is being read, once it is ready, and when it could not be read. In the clip detail, the header has the book title, page, and buttons for OCR, deletion and opening the page in the viewer. **Show text** opens a separate dialog with selectable text, its source, **Copy**, and **Read again**. For a clip saved before OCR existed, **Read text** queues OCR. The collection re-reads its scope every 5 seconds while OCR is pending, for up to 5 minutes.

Open the paperclip beside a cover card's filename to see just that book's clips. Switch between **Date added** and **Page order** above the grid. A clip opens the same detail as **My clips**. Write in **Memo** under the capture and press **Save** to persist the text. **Reset** restores the last saved memo.

In the viewer, **Text** opens the text dialog on the current page. Use the left and right buttons to browse one page at a time. The PDF viewer keeps its reading position. The dialog shows saved results first. If the page has no saved result, PDFit reads and saves usable text embedded in the PDF. For an image-only page, select **Scan page** to ask the configured AI server to read it. An empty result, including a divider with only a watermark, shows **No OCR text** and is saved for later scans. The dialog shows a slow-scan hint after four seconds and a Settings hint when the page needs vision OCR and no AI server is configured.

Page OCR wraps long lines, including indented text and Markdown code blocks, to fit the dialog width. Resizing the dialog or changing its font size reflows the text. Copying the result uses the original saved text.

For a page without body text, choose **Mark as no text** beside **Scan page**. If the page already has OCR text, open the pencil menu first. The popup shows **No OCR text**, and document scans skip recognition for that page. The trash button clears the saved status. When you reopen the page in the dialog, PDFit reads any usable embedded text again.

An explicit scan keeps running when you browse another page or close the dialog. Its result stays available until the PDF changes. A scan request that fails to reach the runtime retries for about 30 seconds. Page and clip OCR are available for local library files. See the [page OCR API](../../../packages/pdfit/docs/api.md#ocr-local-runtime).

### Summarize the current page

Open **Text** and select **Summary**. The underline marks the active tab. If the popup lists missing pages, switch to **OCR** and scan those pages first. PDFit needs the current page and its immediate neighbors. A confirmed blank counts as a neighbor. A one-page document needs only its own text.

Choose **Generate** to summarize the page shown in the popup. The default LLM uses the neighboring pages to interpret references and sentences that cross a page break. Check the result against the original, especially numbers and qualifications.

The pencil opens the saved summary. **Save** splits the edited text into sentences. **Regenerate** asks before replacing your edits. Correcting the OCR leaves the summary in place with a warning. Deleting the current page’s OCR also deletes its summary.

**Read aloud** reads the summary and continues to the next page. Select a progress box to start from that sentence. While you listen, PDFit looks up the next summary and saves a new one only if none exists. It prepares the next page’s audio once it has received the current page’s audio.

If required OCR is missing, playback stops on the affected page and lists the pages to scan. Switching tabs cancels playback and pending requests for the next page. Any summaries already saved remain available.

### Read the page aloud

Open **Text** on a scanned page and choose **Read aloud**. If the page has no saved script, PDFit shows **Generating read-aloud script…** and disables **Prepare script**. The script appears below the OCR text. **Generating audio** shows how many sentences have audio, starting at zero. Playback starts automatically.

Before the script appears, **Prepare script** sits beside **Read aloud**. It creates only the script. PDFit keeps passages in their original order and skips figure captions, labels, tables and parenthetical references. If you choose **Read aloud** while PDFit prepares the script, playback waits for that same script and then starts automatically once the audio is ready. Choose **Stop** while waiting to finish the script without starting playback.

The boxes next to **Read aloud** stay visible at the bottom of the OCR window as the script scrolls. Each box matches one line in reading order. Both the box and the text show the line's audio status. Gray means pending, yellow means loading, and green means ready. A white outline marks the box for the sentence playing now.

Select any box to start at that sentence, even while PDFit is preparing audio, reading or paused. Each click stops the previous playback and starts a new queue. PDFit reuses saved audio or generates the selected sentence first. Playback starts as soon as that sentence is ready. PDFit fills gaps after that sentence first, then saves any missing audio for earlier lines without reading them aloud. If playback catches up with synthesis, it waits and resumes automatically. Reading continues on the next page as usual.

Drag the slider at the bottom right to change the reading volume. The arrows beside it adjust speed in steps of 0.1 from 0.5 to 2.0. Normal speed is 1.0. Both settings take effect immediately and stay in the viewer tab when you jump to a sentence or turn the page. Reloading the tab restores full volume and normal speed.

Use the pencil beside the script heading to edit or remove individual lines, insert a line above an existing one, or add a line at the end. A line keeps its audio if its text stays the same. The trash icon next to a green line clears that line’s audio. The trash icon beside the heading clears the script and its audio.

In Chrome, PDFit starts playback when the first three sentences are buffered. On shorter pages, it starts when all sentences are buffered. The server synthesizes the remaining sentences in parallel while the page plays. Playback waits for more audio if it catches up with the buffer. The left footer button pauses or resumes playback and cancels audio while it is preparing. The viewer can load the next page's audio in advance. It advances when playback ends and stops at the last page. Closing the popup or editing OCR ends the reading session.

In **Settings → AI servers**, register a speech model and choose it under **Default TTS model**. The TTS model and the LLM that prepares the script can use different servers. A new playback request looks up the current TTS model and uses only audio cached for that model and voice. [Read-aloud API](../../../packages/pdfit/docs/api.md#page-read-aloud)

### Document scan

Free starts a background scan when an upload or library refresh registers a new PDF. You can close the viewer. Each account scans one new book at a time, one page at a time. PDFit saves readable PDF text directly. For pages that need image recognition, it uses the default OCR model. If the model is missing or a page fails, the scan skips that page and continues. Open **Pages** to check the results.

Refreshing the same book, renaming it or moving it in PDFit keeps its registration. Previously registered books stay out of the automatic queue. After a restart, the account resumes at the first page it had yet to attempt. A page interrupted during processing may need a manual scan.

Select **Scan** to start at the first page without a saved result. PDFit skips pages with saved text or a confirmed empty result. Once every page has a result, the button disappears. Above the progress bar, a fixed-width button shows up to two in-flight page numbers and the total in flight. Open it to see every in-flight page in a grid that updates as the scan runs. You can keep reading, switch documents, or close a viewer while the server runs the scan.

During a scan, the toolbar shows the current scan’s completion percentage and estimated time left. The percentage counts newly saved pages against the pages that needed scanning at the start. The estimate starts at `00:00`. Each time the browser sees new results, it divides elapsed time by the number saved and multiplies by the number still queued or in progress. On reload, the browser starts measuring from the pages still pending. A page that fails and leaves the queue lowers the final percentage and drops out of the time estimate. [Browser scan model](../../../packages/pdfit/src/front/model/ocrScanModel.ts)

The **Default OCR model** row sets the number of OCR requests that can run at once. The viewer distinguishes waiting pages from active inference. When several documents are scanning, each completed page frees a slot, and books with fewer in-flight pages get the next slot first.

A document has one active scan shared by every viewer of that document. In a manual scan, a retryable failure goes to the back of the queue up to three times. When the model is still loading or the connection drops, OCR briefly waits before sending more images. Invalid requests and pages that hit an OCR output or time limit leave the queue. Cancelling the scan removes waiting model calls and disconnects active ones. A restart clears active manual jobs and keeps saved OCR results for the next scan.

Open **Pages** to check each page. The page numbers use the same colors as the slider and scrollbar.

| Legend | Color | Page status |
| --- | --- | --- |
| Unscanned | Gray | No saved OCR result |
| Queued | Amber | Waiting for a scan slot, retry, or AI worker |
| Scanning | Blue | The model is reading the page |
| No text | Purple | Empty OCR result, including pages marked manually |
| Done | Green | Saved text |
| Script ready | Pink or orange | Pink for the script alone, orange when some sentences have audio |
| Audio ready | Cyan | Every sentence has audio for the current voice settings |

Hover over a page number to see how many sentences have audio. Hover over a shortened scan message to read it in full. Use the refresh button to retry loading page status. Select a page number to close the dialog and jump to that page, even while its status is loading. See the [scan API](../../../packages/pdfit/docs/api.md#document-scan).

## Background tasks

The standalone server runs periodic jobs on one shared schedule and one pool of worker
threads. Cover thumbnails are the first job. Each run recomputes what is missing or
out of date, replaces whatever was still waiting from the previous run, and works
through it with a fixed number of workers. Page text for OCR (`page-text`) plans clips left pending by a restart and retains pending worker submissions for one-page OCR and document scans. Vision calls run outside the worker slots.

| Variable | Default | Effect |
| --- | --- | --- |
| `PDFIT_TASK_INTERVAL_MINUTES` | `60` | Minutes between runs (1 to 1440) |
| `PDFIT_TASK_CONCURRENCY` | `2` | Worker threads shared by all jobs (1 to 16) |
| `PDFIT_TASK_INITIAL_DELAY_SECONDS` | `30` | Delay before the first run after startup |
| `PDFIT_TASK_COOLDOWN_MS` | `0` | Pause after each task before its worker takes the next |
| `THUMBNAILS_ROOT` | `/app/data/thumbnails` | Where cover JPEGs are stored |

`GET /api/tasks/status` shows the queue, what the last run planned, and recent
failures. Deleting the thumbnails folder is safe; the next run renders it again.
