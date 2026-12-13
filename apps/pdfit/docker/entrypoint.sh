#!/bin/bash
set -euo pipefail
umask 0007

STORAGE="${PDFIT_ACCOUNT_DATA:-/app/data/pdfit-accounts}"
MAINTENANCE_SOCKET="${PDFIT_MAINTENANCE_SOCKET:-/run/pdfit-account/maintenance.sock}"
LEGACY_DB="${PGDATABASE:-books}"
if [[ ! "$LEGACY_DB" =~ ^[a-z][a-z0-9_]{0,62}$ ]]; then
  echo '[pdfit] Invalid PostgreSQL legacy database name.' >&2
  exit 1
fi

install -d -o postgres -g postgres -m 0700 "$PGDATA"
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  runuser -u postgres -- initdb -D "$PGDATA" --auth-host=scram-sha-256 --auth-local=peer --locale=C.UTF-8
fi
# Old Free installations used socket trust. The HTTP process now has its own OS identity.
sed -i -E 's/^(local[[:space:]]+all[[:space:]]+all[[:space:]]+)trust([[:space:]]*.*)$/\1peer\2/' "$PGDATA/pg_hba.conf"
runuser -u postgres -- pg_ctl -D "$PGDATA" -l "$PGDATA/pg.log" -o '-h 127.0.0.1' -t 240 start -w

postgres_psql() {
  runuser -u postgres -- env -u PGHOST -u PGUSER -u PGDATABASE -u PGPASSWORD psql -X -v ON_ERROR_STOP=1 "$@"
}
if [ -z "$(postgres_psql -At -d postgres -c "SELECT 1 FROM pg_database WHERE datname='$LEGACY_DB'")" ]; then
  postgres_psql -d postgres -c "CREATE DATABASE \"$LEGACY_DB\""
fi

install -d -o postgres -g pdfit -m 2750 "$STORAGE" "$STORAGE/config"
install -d -o postgres -g pdfit -m 2770 "$STORAGE/accounts" "$STORAGE/shared-pdfs" "$(dirname "$MAINTENANCE_SOCKET")"
export PDFIT_MAINTENANCE_SOCKET="$MAINTENANCE_SOCKET"
if [ -e "$MAINTENANCE_SOCKET" ] || [ -L "$MAINTENANCE_SOCKET" ]; then
  if [ -L "$MAINTENANCE_SOCKET" ] || [ ! -S "$MAINTENANCE_SOCKET" ]; then
    echo '[pdfit] Unexpected account maintenance socket path.' >&2
    exit 1
  fi
  rm -- "$MAINTENANCE_SOCKET"
fi
maintenance_pid=
migration_pid=
web_pid=
shutdown() {
  trap - TERM INT EXIT
  for child in "$web_pid" "$maintenance_pid" "$migration_pid"; do
    if [ -n "$child" ]; then kill "$child" 2>/dev/null || true; fi
  done
  for child in "$web_pid" "$maintenance_pid" "$migration_pid"; do
    if [ -n "$child" ]; then wait "$child" 2>/dev/null || true; fi
  done
  runuser -u postgres -- pg_ctl -D "$PGDATA" stop -m fast -w || true
}
trap 'shutdown; exit 0' TERM INT
trap shutdown EXIT

if [ "${PDFIT_MIGRATE_BOOK_ROOT:-0}" = 1 ]; then
  # CIFS can map file ownership to the HTTP UID. Only this short-lived maintenance
  # process needs to restore mtimes on such a mount, while retaining PostgreSQL peer auth.
  setpriv --reuid=postgres --regid=pdfit --clear-groups --no-new-privs \
    --bounding-set=-all,+fowner --inh-caps=-all,+fowner --ambient-caps=-all,+fowner \
    env -u PGPASSWORD -u POSTGRES_PASSWORD node /app/dist/server/maintenance-main.js book-root-migrate &
  migration_pid=$!
  wait "$migration_pid"
  migration_pid=
fi

runuser -u postgres -g pdfit -- env -u PGPASSWORD -u POSTGRES_PASSWORD node /app/dist/server/maintenance-main.js &
maintenance_pid=$!
for ((attempt=0; attempt<180; attempt++)); do
  if [ -S "$MAINTENANCE_SOCKET" ] && [ "$(stat -c '%a' "$MAINTENANCE_SOCKET")" = 660 ]; then break; fi
  kill -0 "$maintenance_pid" 2>/dev/null || { echo '[pdfit] Account maintenance failed to start.' >&2; exit 1; }
  sleep 1
done
if [ ! -S "$MAINTENANCE_SOCKET" ]; then
  echo '[pdfit] Account maintenance did not become ready.' >&2
  exit 1
fi

runuser -u pdfit -- env -u PGPASSWORD -u POSTGRES_PASSWORD MALLOC_MMAP_THRESHOLD_=65536 MALLOC_TRIM_THRESHOLD_=131072 node /app/dist/server/index.js &
web_pid=$!
wait -n "$web_pid" "$maintenance_pid"
