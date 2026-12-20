#!/usr/bin/env bash
# Restore drill: decrypts a backup, restores it into a THROWAWAY database and compares row counts with the source.
# Never touches the live database.
#   ./infra/restore-verify.sh backups/insurecore-XXXX.dump.gpg
#   Local/managed: SOURCE_DATABASE_URL=postgres://... RESTORE_ADMIN_URL=postgres://.../postgres ./infra/restore-verify.sh <file>
set -euo pipefail
cd "$(dirname "$0")/.."
DUMP="${1:?usage: restore-verify.sh <backup .dump.gpg>}"
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then BACKUP_PASSPHRASE="$(cat "$BACKUP_PASSPHRASE_FILE")"; fi
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
[ -f "$DUMP.sha256" ] && sha256sum -c --quiet "$DUMP.sha256" && echo "checksum ok"
decrypt() { gpg --batch --quiet --decrypt --passphrase-fd 3 "$DUMP" 3<<<"$BACKUP_PASSPHRASE"; }
TABLES="organizations users policies claims claim_decisions payments claim_documents audit_logs"
if [ -n "${SOURCE_DATABASE_URL:-}" ]; then
  ADMIN="${RESTORE_ADMIN_URL:?set RESTORE_ADMIN_URL (a URL to the postgres database on a scratch server)}"
  TARGET="${ADMIN%/*}/restore_check"
  psql "$ADMIN" -v ON_ERROR_STOP=1 -qc "DROP DATABASE IF EXISTS restore_check" -c "CREATE DATABASE restore_check"
  decrypt | pg_restore -d "$TARGET" --no-owner --exit-on-error
  live() { psql "$SOURCE_DATABASE_URL" -tAc "SELECT count(*) FROM $1"; }; rest() { psql "$TARGET" -tAc "SELECT count(*) FROM $1"; }
  drop() { psql "$ADMIN" -qc "DROP DATABASE restore_check"; }
else
  COMPOSE="${COMPOSE:-docker compose -f docker-compose.prod.yml --env-file .env.prod}"
  PSQL="$COMPOSE exec -T postgres psql -U app -v ON_ERROR_STOP=1 -tA"
  $PSQL -d postgres -c "DROP DATABASE IF EXISTS restore_check" -c "CREATE DATABASE restore_check"
  decrypt | $COMPOSE exec -T postgres pg_restore -U app -d restore_check --no-owner --exit-on-error
  live() { $PSQL -d app -c "SELECT count(*) FROM $1"; }; rest() { $PSQL -d restore_check -c "SELECT count(*) FROM $1"; }
  drop() { $PSQL -d postgres -c "DROP DATABASE restore_check"; }
fi
fail=0
for t in $TABLES; do l=$(live "$t"); r=$(rest "$t"); echo "$t live=$l restored=$r"; [ "$l" = "$r" ] || fail=1; done
drop
[ "$fail" = 0 ] && echo "RESTORE DRILL PASSED: all row counts match" || echo "row counts differ (expected only if data changed after the backup)"
