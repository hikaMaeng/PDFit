# Shared tags and Drive covers

2026-12-11 KST.

Build Free with `npm run build:pdfit` and run
`node --test apps/pdfit/tests/free-drive.test.mjs` against PostgreSQL 17 using
`FREE_DRIVE_TEST_DATABASE_URL`. The fixture includes a local book with **Shared
topic**, a connected Drive PDF, and a separate browser identity.

1. Open the fixture with Chrome and Browser Use. Open **Nested** and use the
   **Manage tags** button to add **Shared topic** to **Example.pdf**. The
   sidebar count increases from one to two. Open the sidebar tag and check
   that the results include **Local.pdf** and **Example.pdf**.
2. Open the tag index and check the same two links. Check that the Drive
   link goes to its read-only viewer. Use the integration test to verify that
   global rename and deletion affect both sources and that old Drive tags migrate.
3. Use the Drive card's **Use a real book cover** button. Choose a fixture
   image, apply it, and check the image after reloading. Reopen the dialog and
   use **Restore first page**. The rendered PDF cover should appear again.
4. Deploy Free with the official command. In operational Chrome, check the
   existing Drive folder and the cover dialog. Keep changes to original
   PDFs and test metadata in the fixture.

Record the sidebar tag row, both file names in the shared results, the Drive
cover controls, and the Docker health response.
