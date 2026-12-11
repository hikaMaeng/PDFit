# Drive covers and book details

2026-12-11 KST.

Build Free with `npm run build:pdfit`. Set `FREE_DRIVE_TEST_DATABASE_URL` to an
isolated PostgreSQL 17 database and run `node --test apps/pdfit/tests/free-drive.test.mjs`.
Check that the second test saves book details by Drive file ID, rejects a
different browser, renders a JPEG once, and reads it from the local cache.

Run `node apps/pdfit/tests/free-drive-fixture.mjs --serve` with the same
database address and open `/test/library` in Google Chrome with Browser Use.
The fixture supplies Google metadata and a one-page PDF to the cover worker.

1. Open **Nested**, select **Cover view**, and wait for the card's
   `data-cover-state="ready"`. Use **Add to favorites** and check the pressed
   state. Open **Manage tags**, add a tag, and check it in the dialog.
2. Use **Comments** to save a note with page 1 as a reference.
3. Select **View bookmarks** on the card, then **Clips** in the viewer
   toolbar. Drag over the text on page 1. Check that the clip appears in the
   sidebar and remains after a browser reload.
4. Return to the folder. Open **Add Drive** and check that **Favorites**,
   **Tags**, and **My clips** each list the PDF.
5. After deploying Free, open an existing Drive folder in Chrome. Check
   that the cover loads and the controls are visible. Save all test data
   in the fixture. Record the Docker health result and the browser evidence.
