#!/bin/sh
# One-shot schema step for the bundled stack (the `db-schema` service). Runs on every
# `docker compose up`, so ./update.sh migrates a bundled install with no extra step.
#
# Runs after GoTrue has created the auth schema (schema.sql has foreign keys to
# auth.users and policies that call auth.uid()).
#
#   1. Fresh database: applies supabase/schema.sql in one transaction.
#   2. Ledger: selfhost.schema_migrations records every supabase/migrations file this
#      database has, by filename. When the ledger is first created it is seeded with
#      the files schema.sql already contains, which are NOT run:
#        - supabase/schema-baseline-migrations.txt (the files in supabase/migrations
#          folded into schema.sql) and supabase/squashed-migrations.txt (the older files
#          folded in and deleted, GET-1768), else
#        - every file in supabase/migrations at that moment (schema.sql is taken to
#          be current as of this checkout, as supabase/migrations/README.md says).
#      Squash guard: an existing ledger must hold every file in squashed-migrations.txt
#      (any database created by or updated to Root v0.4.0 or later does). One that does
#      not is older than that, and the files it still needs are no longer shipped: this
#      stops with exit 4 and says to update to v0.4.7 first. Nothing is changed.
#   3. Migrate: applies each file in supabase/migrations missing from the ledger, and
#      records it. Order is the one scripts/check-schema-baseline.sh uses: by date (the
#      YYYY_MM_DD_ prefix), then by filename, and within a day a file that fails is
#      retried after its siblings.
#      Each file runs in its own transaction together with its ledger
#      row, so a failure leaves nothing half-applied and nothing recorded. A file that
#      cannot run in a transaction (CONCURRENTLY, or its own BEGIN / START TRANSACTION /
#      COMMIT / END, looked for outside comments and $$ function bodies) runs on its own
#      and is recorded after it succeeds.
#      The ledger is by filename: a file that is edited after it ran is never run again.
#      A failure stops here with a non-zero exit, so the API does not start against a
#      half-migrated database. Fix the cause and run `docker compose up -d` again. To
#      skip a file on purpose, record it by hand:
#        insert into selfhost.schema_migrations (filename, how) values ('<file>', 'manual');
#   4. Grants and the owner-claim table (post-schema.sql), idempotent, every start.
#   5. While the instance has no owner, prints the setup link (SELFHOST_SETUP_TOKEN).
#
# Only supabase/schema.sql and supabase/migrations are applied. Since GET-1722 that is the whole
# schema: the tables that used to be Cloud-only (supabase/cloud/, GET-924) moved into
# supabase/migrations, so an existing install picks them up here on its next update.
set -eu

export PGHOST=db PGUSER=postgres PGDATABASE=postgres PGPASSWORD="$POSTGRES_PASSWORD"

SUPA=/supabase
MIGRATIONS="$SUPA/migrations"
BASELINE="$SUPA/schema-baseline-migrations.txt"
SQUASHED="$SUPA/squashed-migrations.txt"
LEDGER=selfhost.schema_migrations

q() { psql -v ON_ERROR_STOP=1 -X -q "$@"; }
val() { psql -v ON_ERROR_STOP=1 -X -tA -c "$1"; }
sqlstr() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }

# The date a migration file sorts under: its YYYY_MM_DD_ prefix. A file without one sorts
# last (scripts/check-schema-baseline.sh refuses those, so it should not happen).
file_date() {
  case "$1" in
    [0-9][0-9][0-9][0-9]_[0-9][0-9]_[0-9][0-9]_*) printf '%s\n' "$1" | cut -c1-10; return ;;
  esac
  echo "db-schema: warning: $1 has no date; applying it last" >&2
  echo 9999_99_99
}
# Files on stdin, in apply order on stdout.
in_apply_order() {
  while IFS= read -r f; do [ -n "$f" ] && printf '%s\t%s\n' "$(file_date "$f")" "$f"; done \
    | LC_ALL=C sort | cut -f2
}

# Whether a migration cannot run inside one transaction: CONCURRENTLY, or its own
# transaction control (BEGIN [WORK|TRANSACTION|ISOLATION ...], START TRANSACTION, COMMIT,
# END) at the start of a line. Looked for after dropping -- comments and $tag$-quoted
# bodies, where BEGIN/END are PL/pgSQL blocks, not transactions. A CASE ... END that
# starts a line also matches; such a file then just runs without the wrapper.
needs_own_transaction() {
  awk '
    {
      line = $0; out = ""
      while (line != "") {
        if (tag != "") {
          i = index(line, tag)
          if (i == 0) { line = ""; break }
          line = substr(line, i + length(tag)); tag = ""; continue
        }
        c = index(line, "--")
        d = match(line, /[$][A-Za-z_]*[$]/) ? RSTART : 0
        if (c > 0 && (d == 0 || c < d)) { out = out substr(line, 1, c - 1); line = ""; break }
        if (d > 0) { out = out substr(line, 1, d - 1); tag = substr(line, d, RLENGTH); line = substr(line, d + RLENGTH); continue }
        out = out line; line = ""
      }
      print out
    }' "$1" | grep -Eiq 'concurrently|^[[:space:]]*(begin|start[[:space:]]+transaction|commit|end)([^a-z0-9_]|$)'
}

# ── 1. Schema ────────────────────────────────────────────────────────────────
if [ "$(val "select to_regclass('public.workspaces') is null")" = "t" ]; then
  echo "db-schema: fresh database, applying supabase/schema.sql"
  q --single-transaction -f "$SUPA/schema.sql"
  echo "db-schema: schema.sql applied"
else
  echo "db-schema: public.workspaces exists, skipping schema.sql"
fi

# ── 2. Ledger ────────────────────────────────────────────────────────────────
ls "$MIGRATIONS" 2>/dev/null | grep '\.sql$' | LC_ALL=C sort > /tmp/migrations.txt || true
# Filenames listed in a manifest, comments and blank lines dropped.
listed() { if [ -f "$1" ]; then grep -v '^[[:space:]]*#' "$1" | sed 's/[[:space:]]*$//' | grep '\.sql$' || true; fi; }
listed "$SQUASHED" | LC_ALL=C sort > /tmp/squashed.txt

if [ "$(val "select to_regclass('$LEDGER') is null")" = "t" ]; then
  if [ -f "$BASELINE" ]; then
    { listed "$BASELINE"; cat /tmp/squashed.txt; } > /tmp/seed.txt
    how=baseline
    echo "db-schema: new migration ledger, seeding from schema-baseline-migrations.txt and squashed-migrations.txt"
  else
    cp /tmp/migrations.txt /tmp/seed.txt
    how=schema.sql
    echo "db-schema: new migration ledger, no schema-baseline-migrations.txt; recording every file in supabase/migrations as contained in schema.sql"
  fi
  {
    echo "begin;"
    echo "create schema if not exists selfhost;"
    echo "revoke all on schema selfhost from public;"
    echo "create table $LEDGER (filename text primary key, applied_at timestamptz not null default now(), how text not null);"
    while IFS= read -r f; do
      [ -n "$f" ] && echo "insert into $LEDGER (filename, how) values ($(sqlstr "$f"), '$how') on conflict do nothing;"
    done < /tmp/seed.txt
    echo "commit;"
  } > /tmp/ledger.sql
  q -f /tmp/ledger.sql
  echo "db-schema: ledger seeded with $(val "select count(*) from $LEDGER") files"
fi

val "select filename from $LEDGER" | LC_ALL=C sort > /tmp/applied.txt

# Squash guard (GET-1768): the files folded into schema.sql at v0.4.0 are no longer shipped, so a
# database that never recorded them cannot get them from here.
# A file still on disk (an install directory an older release wrote) is fine: step 3 runs it.
LC_ALL=C comm -23 /tmp/squashed.txt /tmp/applied.txt | LC_ALL=C comm -23 - /tmp/migrations.txt > /tmp/missing.txt
if [ -s /tmp/missing.txt ]; then
  echo "db-schema: this database is older than Root v0.4.0. It has not run $(wc -l < /tmp/missing.txt | tr -d ' ') migrations" >&2
  echo "db-schema: that were folded into schema.sql at v0.4.0 and are no longer shipped, first: $(head -n1 /tmp/missing.txt)" >&2
  echo "db-schema: Nothing was changed. Update to v0.4.7 first, which still ships them, then to this release:" >&2
  echo "db-schema:   from a clone:    ROOT_VERSION=0.4.7 ./update.sh, then ROOT_VERSION=latest ./update.sh" >&2
  echo "db-schema:   with the CLI:    npx @useroothq/cli@0.23.1 update --version 0.4.7, then npx @useroothq/cli@latest update" >&2
  echo "db-schema: supabase/migrations/README.md has the details." >&2
  exit 4
fi

# ── 3. Migrate ───────────────────────────────────────────────────────────────
LC_ALL=C comm -23 /tmp/migrations.txt /tmp/applied.txt | in_apply_order > /tmp/pending.txt
pending=$(wc -l < /tmp/pending.txt | tr -d ' ')
if [ "$pending" = "0" ]; then
  echo "db-schema: migrations up to date ($(wc -l < /tmp/applied.txt | tr -d ' ') recorded)"
else
  echo "db-schema: applying $pending new migration(s)"
  # One file, recorded in the ledger when it applies. Its errors go to /tmp/err/<file>.
  apply_one() {
    record="insert into $LEDGER (filename, how) values ($(sqlstr "$1"), 'applied')"
    if needs_own_transaction "$MIGRATIONS/$1"; then
      q -f "$MIGRATIONS/$1" 2> "/tmp/err/$1" && q -c "$record" 2>> "/tmp/err/$1" && echo "db-schema:   $1 (outside a transaction)"
    else
      q --single-transaction -f "$MIGRATIONS/$1" -c "$record" 2> "/tmp/err/$1" && echo "db-schema:   $1"
    fi
  }
  # Filename order is not dependency order within a day (a file can need a table that a sibling
  # sorting after it creates). So, day by day, a file that fails is retried after its siblings,
  # until a pass applies nothing: the order scripts/check-schema-baseline.sh uses. A failed file
  # left nothing behind (one transaction).
  mkdir -p /tmp/err
  for day in $(while IFS= read -r f; do file_date "$f"; done < /tmp/pending.txt | uniq); do
    while IFS= read -r f; do [ "$(file_date "$f")" = "$day" ] && echo "$f"; done < /tmp/pending.txt > /tmp/day.txt
    while [ -s /tmp/day.txt ]; do
      : > /tmp/left.txt
      while IFS= read -r f; do apply_one "$f" || echo "$f" >> /tmp/left.txt; done < /tmp/day.txt
      if cmp -s /tmp/day.txt /tmp/left.txt; then
        while IFS= read -r f; do echo "db-schema: $f failed:" >&2; cat "/tmp/err/$f" >&2; done < /tmp/left.txt
        exit 3
      fi
      [ -s /tmp/left.txt ] && echo "db-schema:   retrying after their same-day siblings: $(tr '\n' ' ' < /tmp/left.txt)"
      mv /tmp/left.txt /tmp/day.txt
    done
  done
  echo "db-schema: migrations applied"
fi

# ── 4. Grants ────────────────────────────────────────────────────────────────
q -f /selfhost/post-schema.sql
echo "db-schema: grants applied, $(val "select count(*) from pg_tables where schemaname = 'public'") tables in public"

# ── 5. Owner ─────────────────────────────────────────────────────────────────
if [ "$(val "select count(*) from public.selfhost_instance_owner")" = "0" ]; then
  if [ -n "${SELFHOST_SETUP_TOKEN:-}" ]; then
    echo "db-schema: no owner yet. Create the owner account at:"
    echo "db-schema:   https://${APP_DOMAIN:-<APP_DOMAIN>}/signup?setup=${SELFHOST_SETUP_TOKEN}"
    echo "db-schema: only a sign-up with this token becomes the owner."
  else
    echo "db-schema: no owner yet. Create the owner account at:"
    echo "db-schema:   https://${APP_DOMAIN:-<APP_DOMAIN>}/signup"
  fi
fi
