# Viewer book index test

Created 2026-11-29.

## Setup

Deploy Free with `npm run deploy:standalone` in a separate Compose project. Point `PDFIT_BOOKS_SOURCE` and `PDFIT_DATA_PATH` at disposable directories. Place two eight-page PDFs named `index.pdf` and `second.pdf` under `IndexFixture` in the library. The [PDF fixture helper](../acceptance/lib/pdf-fixtures.mjs#createPageNumberPdf) can generate both files. Start with an empty index for each PDF. Confirm that `/health` returns 200 and both PDFs appear in the mounted library.

Set `PDFIT_TEST_ORIGIN` to the published loopback URL and `PDFIT_TEST_OUTPUT` to a folder under `test/YYYYMMDD`. Set `HEADLESS_BROWSER_EXECUTABLE` to a Chrome or Chromium executable with a working WebGPU adapter. To rerun against a fresh fixture folder, set `PDFIT_TEST_FOLDER` to its name. Run `node apps/pdfit/tests/viewer-book-index-browser.mjs` from the workspace root. The script saves both indexes and renames the second fixture.

## Checks

| Step | Expected result |
| --- | --- |
| Open Index next to Contents and dismiss it with Escape | Named non-modal popup, with focus returned to Index |
| Paste OCR text with repeated terms, a two-column line, a wrapped page list, a page range, and an unpaired line | Merged references and a visible review list |
| Map printed page 1 to PDF page 3, then edit, add, and remove keywords | Targets change together. Out-of-range references stay disabled. A failed save leaves the draft available. |
| Search and click two page links, then use the toolbar outside the popup | Each link opens its page and the popup stays open. The viewer toolbar remains usable. |
| Reload and shrink the viewport to 390 by 844 | The saved mapping reappears. The popup fits below the wrapped toolbar. |
| Open the second PDF, race two first writes, submit invalid data, then rename the file | Separate empty index, one successful write, one 409, a 400 for invalid input, and the saved index at the new filename |
| Save 163 fixture entries to the renamed PDF, then activate section buttons by mouse and keyboard on desktop and mobile | The 8px buttons stay below the title bar while the list scrolls to the chosen section. The PDF page stays put. |
| Search within the large index, clear the search, and open Edit | Only matching sections can be selected during search. View and Edit render all 163 items when search is empty. |
| Jump to the last section at mobile width and select the eighth page link on a long keyword | The row wraps inside the popup, and the selected link opens PDF page 8. |

Record the browser result, trace, desktop and mobile screenshots, Docker health, and mounted fixture filenames. Locate the trigger by `viewer-index-open`, the popup by dialog role and name **찾아보기**, and rows by keyword within a list item. Find section buttons inside the **찾아보기 구간** navigation landmark. Page buttons have labels such as **PDF 6쪽 (책 4쪽)**.

## Large index rendering

Run the same Chrome scenario against both builds on one host. Intercept the index GET in the browser and return 5,000 terms with three page links each. Put 4,700 terms in **가** and the remaining 300 in **z**. Open the viewer and wait for the PDF before timing the popup.

Time the initial open, a search for the 300 terms, clearing the search, and a jump to **z**. Verify the row counts and the final focus, then allow two animation frames for each measured action. Use a fresh browser context for each of three desktop runs at 1440 × 900 and one mobile-width run at 390 × 844. Keep the browser timings and Chrome DevTools Protocol script and layout durations.
