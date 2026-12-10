# Architecture

| Path | Contract | Drill-down |
| --- | --- | --- |
| `src/front/main.tsx` | Integrated service UI and Settings composition. | `src/front/main.tsx` |
| `src/front/viewer-main.tsx` | Dedicated viewer browser entry. | `src/front/viewer-main.tsx` |
| `src/server/index.ts` | One HTTP server. Each protected request selects its account DB from the Better Auth session. | [Account runtime](accounts.md) |
| `src/server/auth/`, `src/server/accounts/` | Credentials, session lifecycle, PostgreSQL account DBs and mount grants. | [Account runtime](accounts.md) |
| `src/server/runtime/`, `src/server/shared-folders/` | Privileged maintenance, scoped workspaces and shared volume reconciliation. | [Account runtime](accounts.md) |
| `BOOKMARKS_ROOT` | Writable local bookmark JPEG storage, isolated from the PDF library mount. | `docker-compose.yml` |
| `src/server/routes/settings.ts` | AI server settings routes. | `src/server/routes/settings.ts#createSettingsRouter` |
| `src/server/services/settingsStore.ts` | PostgreSQL settings persistence. | `src/server/services/settingsStore.ts#PostgresSettingsStore` |
| `docker/` | Single runtime image and embedded PostgreSQL startup. | `docker/Dockerfile` |
