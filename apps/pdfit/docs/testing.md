# Testing

`npm run verify:repo` checks repository and Compose contracts. After `npm run build:pdfit`, `npm run verify:pdfit` checks the Free service and viewer artifacts. The [shared test guide](../../../packages/pdfit/docs/testing.md) lists isolated code tests.

Use [Browser Use in Google Chrome](../../../docs/08-verification-and-evidence.md#chrome-실증-테스트) for deployed behavior. Use `npm run deploy:standalone` with a separate Compose project, library and PostgreSQL directory for cases that write data. Start with the [Free acceptance plan](../tests/plans/free-acceptance-matrix-20260416.md) for a full run.

| Area | Regression plans |
| --- | --- |
| Library and folders | [Deletion and background work](../tests/plans/integrity-20261222.md), [Subfolders](../tests/plans/local-subfolders-20261202.md), [Unicode order](../tests/plans/folder-unicode-order-20261113.md), [recent books](../tests/plans/recent-books-20261127.md), [large library rendering](../tests/plans/rendering-improvement-20261129.md) |
| Upload and tags | [Drag-and-drop upload](../tests/plans/drag-drop-upload-20260818.md), [large upload](../tests/plans/large-upload-20260818.md), [untagged upload](../tests/plans/untagged-upload-20261124.md), [tag editing](../tests/plans/tag-editing-20261123.md), [tag folder editing](../tests/plans/tag-folder-edit-20261124.md), [active tag deletion](../tests/plans/tag-delete-active-20261124.md) |
| Covers and cards | [Cover path](../tests/plans/cover-path-20261201.md), [cover tag drag](../tests/plans/cover-tag-drag-20261123.md), [cover selection](../tests/plans/real-cover-early-selection-20261123.md), [local cover images](../tests/plans/real-cover-local-image-20261129.md), [book comments](../tests/plans/book-card-comments-20261124.md) |
| Viewer rendering and controls | [Input and restore matrix](../tests/plans/viewer-full-matrix-20260805.md), [canvas movement](../tests/plans/viewer-canvas-move-20261202.md), [background](../tests/plans/viewer-background-20261127.md), [toolbar and export](../tests/plans/viewer-toolbar-export-20260923.md), [page file cache](../tests/plans/pdf-file-cache-20261201.md), [detail DPI](../tests/plans/pdfgpu-detail-dpi-20261226.md) |
| Viewer tools | [OCR](../tests/plans/ocr-20261112.md), [OCR and speech cache](../tests/plans/ocr-speech-cache-20261204.md), [page scan](../tests/plans/viewer-scan-20261124.md), [translation](../tests/plans/viewer-page-translation-20261202.md), [read aloud](../tests/plans/page-speech-20261203.md), [index](../tests/plans/viewer-book-index-20261129.md), [Bot tools](../tests/plans/book-bot-tools-20261130.md) |

Other scenarios are listed under [test plans](../tests/plans/). Prior runs stay in [reports](../tests/reports/). Store new screenshots and recorded results under `test/YYYYMMDD/<run>/`.
