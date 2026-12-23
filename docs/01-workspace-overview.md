# PDFit workspace

`apps/pdfit` builds the library, settings, and viewer as one deployable application. `packages/pdfit` provides the viewer components, server routes, PDFGPU runtime, and PostgreSQL metadata store. `packages/pdfit-bot2` owns the independent Bot2 assistant.

The root manifest lists these three npm workspaces explicitly. Keep the lockfile in sync. Run `npm run verify:repo` to check the workspace list, import boundaries, Compose configuration, model requests, and release contract.

Run `npm run deploy:standalone` or `npm run deploy` to start the app. Open [PDFit](http://127.0.0.1:15203/) on the host. See [build and deployment](03-build-deploy-and-compose.md) for volume and port settings.
