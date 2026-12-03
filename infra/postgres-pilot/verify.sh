#!/usr/bin/env bash
set -euo pipefail

pilot_dir=$(cd -- "$(dirname -- "$0")" && pwd)
cluster=$(mktemp -d /tmp/jeevika-pg-pilot.XXXXXX)
cleanup() {
  if [[ -f "$cluster/data/postmaster.pid" ]]; then
    pg_ctl -D "$cluster/data" -m fast -w stop >/dev/null
  fi
  rm -rf -- "$cluster"
}
trap cleanup EXIT

initdb -D "$cluster/data" --auth-local=trust --auth-host=reject --no-locale >/dev/null
pg_ctl -D "$cluster/data" -l "$cluster/postgres.log" -o "-h '' -k $cluster" -w start >/dev/null
export PGHOST="$cluster" PGPORT=5432 PGDATABASE=postgres PGUSER="$(id -un)"
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS

psql -X -v ON_ERROR_STOP=1 -q -f "$pilot_dir/schema.sql" -f "$pilot_dir/verify.sql" >/dev/null
pg_dump --schema=jeevika_pilot --format=custom --file="$cluster/pilot.dump"
createdb jeevika_pilot_restore
pg_restore --exit-on-error --dbname=jeevika_pilot_restore "$cluster/pilot.dump"
psql -X -v ON_ERROR_STOP=1 -q --dbname=jeevika_pilot_restore <<'SQL'
BEGIN;
SET LOCAL ROLE jeevika_pilot_app;
SELECT set_config('jeevika.org_id', 'synthetic-a', true);
DO $$ BEGIN
  IF (SELECT count(*) FROM jeevika_pilot.journals WHERE debit_paise = 4200 AND credit_paise = 4200) <> 1
      OR (SELECT units FROM jeevika_pilot.stock WHERE batch_id = 'early') IS DISTINCT FROM 0
      OR EXISTS (SELECT FROM jeevika_pilot.encounters) THEN
    RAISE EXCEPTION 'restored journal, stock, or consent differs';
  END IF;
END $$;
ROLLBACK;
SQL
printf 'PostgreSQL synthetic isolation and restore passed\n'
