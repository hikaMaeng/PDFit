# Blank OCR pages and scan cancellation

## Goal

Save a confirmed empty result without re-running inference on each document scan. Stop an active inference when the reader cancels the scan.

## Environment

Run `npm run test:ocr` from the workspace. For live acceptance, use the deployed Free service and its existing Chrome viewer tab with a vision model configured.

## Steps and expected results

1. Run the OCR suite. A PDF with no drawing operators should need no model. A model that returns the no-text marker should disconnect and leave a cached blank result. A second document scan should reuse it.
2. In the OCR suite, cancel after the test server sends HTTP headers and a reasoning frame. The server should observe the connection close. The next document should acquire the slot. A truncated response should exit without a retry or cached text.
3. In Chrome, start the scan of `생성형 AI의 구조.pdf` from page 82. Once a page enters active inference, select **취소**. The scan should reach **스캔을 취소했습니다.** and the server log should record an aborted page.
4. Scan again and open OCR on pages 82, 108, 116 and 124. Each divider should show the OCR empty state. Refresh and repeat the document scan. The blank pages should reuse their saved results.

## Evidence

Capture Docker health and the `vision-request`, `vision-response`, `page.finished` and `job.finished` events for the corresponding scan IDs. In Chrome use the **스캔 상태**, **취소**, and **페이지 텍스트 읽기** controls and the `page-ocr-empty` test ID.
