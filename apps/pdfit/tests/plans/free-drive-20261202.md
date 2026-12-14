
# Free Google Drive test plan

Created 2026-12-02.

## What to verify

- Start a connection from Free without exposing its HTTP service to Google.
- Register two folders under one account and a folder of the same name under a second account.
- Check that first registration and first open of an existing mount index all
  pages. Reopen indexed folders, including an empty folder, without Google or
  OAuth bridge calls.
- Check that local folders and connected Drive accounts have independent
  sections. Expand multiple registered folders under one account and open a
  folder with the same name under the other account.
- Add a PDF to the source, verify that normal browsing still shows the saved
  list, and refresh the selected folder. Verify the next read includes the
  added PDF. Check that an incomplete response preserves the saved entries and
  a missing folder lookup lists only that folder.
- Open a PDF in the shared viewer. Move it outside the registered folder and
  verify it can no longer open and disappears from the saved list.
- Deny requests from a different browser or for a file outside the registered folder.
- Remove a folder and disconnect an account. Verify that the other folders still open.

## Test setup

Use `npm run build:pdfit` and set `FREE_DRIVE_TEST_DATABASE_URL` to a test
PostgreSQL database. The integration test creates an isolated schema and uses
fixtures for Google Drive and the OAuth bridge. Run
`node --test apps/pdfit/tests/free-drive.test.mjs`.

For the isolated Chrome run, serve the compiled Free app with
`node apps/pdfit/tests/free-drive-fixture.mjs --serve`. Open `/test/library` on
the printed URL in Google Chrome with Browser Use. This endpoint starts a
synthetic browser session with a legacy mount. Open **Nested** and find
**Example.pdf** in the document list. Switch between **List view** and
**Cover view**. From `/test/source`, select **Add new PDF to fixture Drive** and
confirm the list still shows one file. Select **Refresh**, then check for
**Newly added.pdf** and a count of two.

### Sidebar folder depth

Open **Google Drive (first@example.test)** and **Google Drive
(second@example.test)** in the sidebar. Collapse **Folders** and check that
both Drive sections stay open. Collapse the first account and check that the
second account's **Shared name** link stays visible. Reopen the first account.
Its **Shared name** and **Second folder** rows line up with **Local books**.
Under the first **Shared name**, **Empty** and **Nested** line up with **Local
subfolder**. Use the **Nested** button to reveal and open **Level two**. Check
that the local subfolder, the Drive subfolders, and **Level two** use only
indentation, with no line before the label. Check that **Level two** is current
and **Level three** appears in the main folder list. Reload and check that the
account and selected branches open again.

Open **Second folder** under the first account to find **Outside.pdf**.
Open **Shared name** under the second account to find **Different.pdf**.
Use **Add Drive folder** on the second account and check that its form has
focus. Use **Manage Drive** on the first account and check that it appears
first on the management page.

Open `/test/source` and select **Add folder to fixture Drive**. Check that the
sidebar still shows the saved folders. Use **Refresh** in **Nested**, then
check that the **New nested folder** link appears in its sidebar branch. Capture
the expanded sidebar and the main folder list in the Chrome evidence.

Use the English **Add Drive** link, **Connect Google account** button, account
regions named by email, and text fields labeled **Drive folder link or ID**.
Open the file link. Check the viewer heading, WebGPU status, rendered page
and **Download document** dialog. Use **Back to list** to return to the same
folder. Capture the folder and viewer. The integration test checks download
bytes, the attachment filename and HTTP 206 independently.

## Hosted test

Check the OAuth bridge health on the published origin. Use two real Google
accounts to repeat the browser scenario over LAN. Add a PDF outside PDFit and
confirm it appears after refreshing. Check refresh after the access token
expires. Verify that the existing Pro session can still open its library.
