# Runtime Contract

The standalone application runs as the Compose service `pdfit`. Compose names the container `<project>-pdfit-1`; with the
default project name from the repository folder, this is `pdfit-pdfit-1`.

The image is based on `pgvector/pgvector:pg17` and copies the prebuilt
`apps/pdfit/dist` artifact. The Dockerfile does not build the project.

The container listens on `15201` internally. Compose publishes one port at
`127.0.0.1:${PDFIT_STANDALONE_PORT:-15203}`. A reverse proxy uses the published port.

The app serves `/` and `/viewer` and stores runtime state under `/app/data`.

Health is provided at `GET /health`. The Compose service uses `init: true` and `restart: unless-stopped`.
