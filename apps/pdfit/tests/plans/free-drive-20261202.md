
# Free Google Drive test plan

Created 2026-12-02.

## What to verify

- Start a connection from Free without exposing its HTTP service to Google.
- Register two folders under one account and a folder of the same name under a second account.
- Browse nested folders, refresh, and open a PDF in the dedicated reader.
- Deny requests from a different browser or for a file outside the registered folder.
- Remove a folder and disconnect an account. Verify that the other folders still open.

## Test setup

Use `npm run build:pdfit` and set `FREE_DRIVE_TEST_DATABASE_URL` to a test
PostgreSQL database. The integration test creates an isolated schema and uses
fixtures for Google Drive and the OAuth bridge. Run
`node --test apps/pdfit/tests/free-drive.test.mjs`.

For browser verification, serve the compiled Free app with
`node apps/pdfit/tests/free-drive-fixture.mjs --serve`. Work from the URL printed
by the fixture. When the browser opens the fixture Google sign-in page, the
test completes it with `POST /test/authorize/:id` on the fixture. The browser then
polls the same Free API used in production.

Use the English **Add Drive** link, **Connect Google account** button, account
regions named by email, and text fields labeled **Drive folder link or ID**.
On the mounted folder page, use the file's link name and verify the reader
heading and the rendered page. Download the PDF and compare its bytes with the fixture.
The integration test checks the HTTP 206 response separately.

## Hosted test

Check the OAuth bridge health on the published origin. Use two real Google
accounts to repeat the browser scenario over LAN. Add a PDF outside PDFit and
confirm it appears after refreshing. Check refresh after the access token
expires. Verify that the existing Pro session can still open its library.
