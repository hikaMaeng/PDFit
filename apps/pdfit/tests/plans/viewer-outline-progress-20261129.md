# Outline progress and pasted text

Created 2026-11-29 KST. Run Free in a separate Compose project on port 15237 with an empty database and an `OutlineFixture` folder. Generate `save-failure.pdf` with bookmarks and `catalog-final.pdf` and `import-final.pdf` without bookmarks using [the fixture builder](../../../../packages/pdfit/tests/fixtures/outlinePdf.mjs).

1. Delay the stored lookup and confirm that the dialog shows the storage stage. Let the PDF supply bookmarks, then delay and fail initialization. Click a linked entry before the write settles. Confirm that the failure leaves the entries available and the database lookup returns 404.
2. Open `catalog-final.pdf` with PDFGPU. Pause the YES24 response and check the earlier PDF stages. Return a listing with headings that the fixture cannot match. Check that the unlinked entries remain visible and storage stays empty. Seed an existing outline and repeat with **Regenerate**. Check that the existing outline stays in the viewer and database.
3. Open `import-final.pdf` on a 390-pixel viewport. Fail the catalog lookup and paste OCR-style text with a separate page-number line and a table row. Stall the temporary PDF read and use the entries found so far. Return to the original text, repeat with the PDF available, and supply a known printed/PDF page pair. Edit a title, save, and reload. Check the headings, depth, links, and navigation.
4. Run the outline unit suite for interruption after a confirmed match, number parsing, and initialization conflicts.

Capture container health, mounted fixture names, Chrome page errors, screenshots, and a Playwright trace. Open the dialog with `viewer-outline-open`. Scope the named stage rows to `pdf-outline-progress` and the outline entries to `pdf-outline-list`. Locate the import controls by their visible labels.
