# Large PDF upload test plan

## Goal

Verify that a PDF larger than the former 200 MB limit can be uploaded through
the production browser UI and Docker service.

## Steps

1. Deploy an isolated Free test instance with the 2048 MB default.
2. Create a uniquely named 201 MiB sparse PDF test fixture.
3. Open the test folder in Google Chrome with Browser Use.
4. Select the fixture through the real file input and wait for the upload API.
5. Check the uploaded filename in the list and HTTP 200 in Chrome's network log.
6. Delete only the uniquely named uploaded fixture and local temporary file.
7. Run repository and deployed-browser verification.

## Pass criteria

- The 201 MiB browser upload returns HTTP 200.
- The temporary uploaded file is removed after verification.
- The deployed container remains healthy.
