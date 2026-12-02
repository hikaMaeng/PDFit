# Viewer toolbar labels

Created 2026-11-20.

## Goal and setup

Verify the shared toolbar on an isolated standalone Docker instance with headless Chrome and WebGPU. Use a disposable books directory and database. Set `PDFIT_TOOLBAR_FIXTURE_ROOT` to that books directory and run `node apps/pdfit/tests/viewer-toolbar-labels-browser.mjs` to create a three-page PDF for each theme. Clear that variable, deploy via `npm run deploy:standalone`, check `/health` and confirm the fixture PDFs are visible inside the container. [Toolbar source](../../../../packages/pdfit/src/front/components/ViewerToolbar/index.tsx)

## Scenario

Set `PDFIT_TEST_ORIGIN` to the candidate origin and rerun the browser script. It opens the WebGPU viewer in Korean, once in each theme, and records the active backend. Verify OCR and Download appear only in the toolbar, each icon has an English caption below it, and button names remain Korean. At 1440 px the toolbar fits on one row. At 375 px it wraps without horizontal overflow. In both widths, check for the divider at the start of the OCR and Scan group, after Bot in the toolbar order. OCR, Scan, start page and Start share one row.

Switch to two pages to check the Cover label, switch back, enter a custom zoom, and open page OCR from page 2. Open the Scan status grid, jump to page 3, and run a scan starting there. The toolbar shows `100% · 00:00` after the last page saves. Open and close Index after the scan. Download the PDF and compare all bytes. [Page OCR scenario](viewer-page-ocr-20261125.md)

## Evidence and locators

Use the `viewer controls` toolbar and localized button and spinbutton names. Find the completed scan by its title, `100% 완료, 남은 예상 시간 00:00`. `page-ocr-open` and `document-export-open` identify the action buttons when checking the title header. `spread-cover-alone`, `viewer-page-indicator`, and `page-ocr-text` identify the conditional cover toggle, page count, and OCR result. Record container health, the OCR request page and response code, downloaded bytes, JavaScript errors, and screenshots for both widths and themes under `test/YYYYMMDD/`.
