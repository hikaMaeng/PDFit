# PDFit Free 0.6.0 release checks

On December 17, 2026, we deployed `cf8fa416` from `main` with `npm run deploy:standalone`. The command took 200 seconds. Docker reported a healthy service on `127.0.0.1:15203`. The runtime package and the library header both showed 0.6.0.

## Build and tests

- The release contract matched PDFGPU 0.1.18. The import boundaries, model request policy, Compose configuration and Free artifact checks passed.
- All 73 tests passed across the PDFGPU integration, spread pairing, background tasks, OCR and model request policy suites.
- The full repository check stopped at the service version comparison. The hosted packages remain on 0.4.32. We did not deploy the hosted service.
- For [#18](https://github.com/hikaMaeng/PDFit/issues/18), the bookmark router test passed. Node 26.4.0 stopped the document export test before its assertions because the JSON import for `en-ru.json` lacked a type attribute. This pair ran separately from the 73 tests.

## Google Chrome

Chrome Browser Use opened the published health endpoint and the production library. The health response identified `pdfit` and returned `ok: true`.

The first book reopened at page 41 and showed its OCR text. The contents dialog reported a failed lookup. Its log showed no saved outline, PDF bookmarks, ISBN or bookstore result. The index dialog reported no saved entries.

Title search found a second book with both types of saved data. Its contents listed chapter links, and the index showed entries with links to PDF and printed page numbers. We did not regenerate or edit either book.

## Data checks

We checked the dump catalog and file hash for each of five PostgreSQL databases before deployment. All 293 public tables remained present. Row counts stayed the same in 290 tables and grew in the OCR search, embedding sources and embedding work tables. The OCR worker was running again after the container replacement. We did not wait for the queue to finish.
