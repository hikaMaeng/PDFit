# Free browser cache verification, 2026-12-16

## Incident

From 16:18 through 16:21 KST the proxy recorded 566 HTTP 503 responses for the reported PDF. The OCR log reported an unreachable library volume. At inspection the book had no stored outline or OCR search rows. The database had no waiting locks in the sample. The PDF, thumbnail files and OCR cache use the book volume. PostgreSQL uses a separate local volume.

## Checks before deployment

The Free build, artifact check and standalone Compose configuration passed. The focused Node suite covered account isolation, conditional reads, revocation, eviction, thumbnails, OCR, file changes and PDF.js. It passed 119 tests. The two tests requiring a database passed in a separate run with PostgreSQL 17. That run passed all 16 tests in the file operations and outline storage suites. The temporary container `pdfit-browser-cache-test-20261216` used tmpfs and was removed.

The PDF.js fixture opened the outline and page text after PDFGPU transferred its buffer. Both used the original download. The mock worker required a current 304 to reuse a body and rejected offline and unauthorized reads. These checks do not measure live browser latency.

Repository verification still flags the existing import from `common/protocol/study-comic/batch.ts` to `common/outlines/preface.ts`. The architecture check also reported three findings.

```
check name=pair:pdfit status=violation detail=missing-packages/pdfit_domain
check name=exact-versions status=violation detail=non-exact-version-ranges
check name=protocol-structure status=violation detail=protocol-folder-shape
```

## Pending Chrome acceptance

Browser Use exposed only the in-app browser in this session. Google Chrome acceptance remains open. Reopen a local and a shared PDF, compare transfers, check thumbnail refresh after a cover change, then open the outline and OCR on page 18. Verify a changed PDF and a revoked share cannot reuse old bytes. Check logout and account switching. See the [cache policy](../../docs/api.md#browser-cache-policy).
