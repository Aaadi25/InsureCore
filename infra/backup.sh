#!/usr/bin/env bash
# Encrypted logical backup of the InsureCore database.
#   Docker server:  BACKUP_PASSPHRASE=... ./infra/backup.sh
#   Managed DB (Neon): BACKUP_DATABASE_URL="postgres://...sslmode=require" BACKUP_PASSPHRASE=... ./infra/backup.sh
# Output: backups/insurecore-<UTC time>.dump.gpg (AES-256, symmetric). Without BACKUP_PASSPHRASE the script refuses to run,
# so an unencrypted backup is never written by accident. Keeps KEEP_DAYS days locally; copy the folder off-host.
# Cron example: 15 2 * * * cd /opt/app && BACKUP_PASSPHRASE_FILE=/root/.backup_pass ./infra/backup.sh >> /var/log/insurecore-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
BACKUP_DIR="${BACKUP_DIR:-./backups}"; KEEP_DAYS="${KEEP_DAYS:-14}"
COMPOSE="${COMPOSE:-docker compose -f docker-compose.prod.yml --env-file .env.prod}"
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then BACKUP_PASSPHRASE="$(cat "$BACKUP_PASSPHRASE_FILE")"; fi
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE or BACKUP_PASSPHRASE_FILE (backups are always encrypted)}"
mkdir -p "$BACKUP_DIR"; umask 077
f="$BACKUP_DIR/insurecore-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
if [ -n "${BACKUP_DATABASE_URL:-}" ]; then dump() { pg_dump "$BACKUP_DATABASE_URL" -Fc --no-owner; }
else dump() { $COMPOSE exec -T postgres pg_dump -U app -d app -Fc; }; fi
dump | gpg --batch --yes --quiet --symmetric --cipher-algo AES256 --passphrase-fd 3 -o "$f" 3<<<"$BACKUP_PASSPHRASE"
[ -s "$f" ] || { echo "backup is empty" >&2; rm -f "$f"; exit 1; }
sha256sum "$f" > "$f.sha256"
find "$BACKUP_DIR" -name 'insurecore-*.dump.gpg*' -mtime +"$KEEP_DAYS" -delete
echo "backup ok: $f ($(du -h "$f" | cut -f1)), sha256 $(cut -c1-16 "$f.sha256")…"
