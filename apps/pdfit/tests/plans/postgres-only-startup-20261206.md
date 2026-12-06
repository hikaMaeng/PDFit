# Free PostgreSQL startup test

## Created

2026-12-06 KST

## Goal

Verify that Free starts with PostgreSQL and serves its existing library and viewer after removal of the legacy importer.

## Steps

1. Search the Free and shared runtime, Pro checkouts, package manifests, and lockfile for references to the retired importer and database.
2. Build the Free runtime and check the emitted server files for the retired importer.
3. Run the metadata-store tests against a temporary PostgreSQL 17 instance with pgvector.
4. Start the built app with a fresh PostgreSQL instance and a disposable file at the old import path. Open the fixture library with Chrome and compare the file hash before and after startup.
5. Deploy Free with `npm run deploy:standalone`. Check Docker health and the published port.
6. Open Free in Google Chrome with Browser Use. Confirm that the library list loads and open an existing PDF.

## Expected results

The application builds without the retired importer, the PostgreSQL tests pass, and Free serves the library and viewer after restarting.

## Evidence

Record static checks, PostgreSQL tests, Docker health, and the browser result in the matching test report.
