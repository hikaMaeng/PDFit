# Migration And Data Contract

Shared viewer metadata is stored in PostgreSQL tables:

* `reading_progress`
* `tags`
* `book_tags`
* `viewer_state`

Integrated settings use:

* `ai_servers`
* `ai_server_models`
* `app_settings`

Free initializes its metadata schema in PostgreSQL at startup. The settings store copies existing PostgreSQL `pro_settings` rows into `app_settings` when present.

The host library is read-only from the application perspective unless a user explicitly uploads or creates content through the UI. Bind visibility must be verified inside Docker, not inferred from the Windows drive mapping.
