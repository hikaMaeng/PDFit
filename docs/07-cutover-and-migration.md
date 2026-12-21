# Upgrading PDFit

Back up PostgreSQL and the library before upgrading. Keep the current volume names and the paths for data, books, and bookmarks in the local `.env`.

Run `npm install` and `npm run verify:repo` from the repository root. Run `npm run deploy:standalone` and check [health](http://127.0.0.1:15203/health). Open an existing book and check the saved page and bookmarks.

The service and viewer share one Express process. The default host port is 15203. The port inside the container remains 15201.
