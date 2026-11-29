# Viewer popup title bars

Created 2026-11-29.

Verify that the viewer's popup and floating panel title bars accept drag gestures across their full width. Controls inside each bar must still respond to clicks and taps.

## Environment

Build and deploy Free with `npm run deploy:standalone`. Confirm Docker health and check the published `/health` endpoint. The Playwright script uses Chrome with WebGPU and serves a three-page PDF, a clip, and an active scan from fixtures. It intercepts write requests so the test cannot change the real library.

## Scenario

1. Set `PDFIT_TEST_ORIGIN` and `PDFIT_TEST_ARTIFACT_DIR`. Run `node apps/pdfit/tests/viewer-popup-title-bars-browser.mjs`.
2. Open each window in the WebGPU viewer. Drag its title bar from the outer margins, away from the grip and buttons. Confirm the box moves by the requested amount and keeps its size. Repeat with touch emulation, starting clear of nearby buttons' larger touch targets. The tool palette's collapse button occupies the left part of its bar, so use the right edge there.
3. Focus the title bar and press Shift+Right. Confirm a 20 px move. Use the chat history, comment filter, OCR page arrows, image reset, and palette collapse and expand controls and check that they leave the position alone. Close the relevant popups with the X, Escape, or their existing action.
4. Save screenshots and result JSON. Keep the Playwright trace if a case fails. Record browser errors and the Docker health check.

Scope each title bar to its named dialog or panel using `data-viewer-popup-title-bar`. Use accessible button names for toolbar actions, with `page-ocr-open`, `viewer-outline-open`, `document-export-open`, and `bookmark-card` for the existing test anchors.

## Source inventory

| Viewer entry | Surface | Previous movement |
| --- | --- | --- |
| Document and viewer toolbar | Bot, Comments, Contents | Inner title area and grip |
| Document toolbar | Page OCR | Grip only |
| Annotation tools | Tool palette | Grip only |
| Annotation tools | Clip list | Inner title area and grip |
| Document and viewer toolbar | Download, scan status, pages in progress | Fixed |
| Viewer toolbar | Image adjustments, background color | Fixed |
| Annotation tools and clip list | Annotation style, clip editor | Fixed |
| Document title | File information, when the viewer config enables it | Fixed |

The Free entry exposes the first 13 surfaces. To test file information, enable `bookMetadataEnabled` in a fixture browser and open a book with a fixture Drive ID. Run the same drag, keyboard, and dismissal checks. Toasts, tooltips, and the inline annotation text editor have no title bar.
