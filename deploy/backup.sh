#!/bin/sh
# Nightly backup of the database and uploaded files into /backups (the ./backups folder on the host).
# Runs inside the `backup` service. `backup.sh now` makes one backup immediately and exits.
set -u
# Backups contain every message, password hash and upload: readable by the owner only.
umask 077

KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
# Strip a leading zero ("03"): busybox arithmetic reads it as octal and fails on 08/09.
HOUR="${BACKUP_HOUR:-3}"
HOUR="${HOUR#0}"

# Each step must succeed; on failure the partial files are removed and old backups are kept.
backup() {
  stamp="$(date -u +%Y%m%d-%H%M)"
  echo "Yedek alınıyor: $stamp"
  if ! pg_dump -h postgres -U sisoda -d sisoda -Fc -f "/backups/db-$stamp.dump.tmp"; then
    rm -f "/backups/db-$stamp.dump.tmp"
    return 1
  fi
  # Volume files (*.dat/*.idx) are append-only; the filer's LevelDB metadata can change during the
  # copy, so a backup taken under heavy upload activity may need `weed fix` after restoring.
  if ! tar -czf "/backups/files-$stamp.tar.gz.tmp" -C /files .; then
    rm -f "/backups/db-$stamp.dump.tmp" "/backups/files-$stamp.tar.gz.tmp"
    return 1
  fi
  mv "/backups/db-$stamp.dump.tmp" "/backups/db-$stamp.dump"
  mv "/backups/files-$stamp.tar.gz.tmp" "/backups/files-$stamp.tar.gz"
  date -u +%Y-%m-%dT%H:%M:%SZ > /backups/last-ok
  # -mtime +N matches files older than N full days, so KEEP_DAYS - 1 keeps KEEP_DAYS days.
  find /backups -maxdepth 1 \( -name 'db-*.dump' -o -name 'files-*.tar.gz' \) -mtime +"$((KEEP_DAYS - 1))" -delete
  echo "Yedek tamam: db-$stamp.dump, files-$stamp.tar.gz"
}

if [ "${1:-}" = "now" ]; then
  backup || { echo "Yedek ALINAMADI, ayrıntılar yukarıda." >&2; exit 1; }
  exit 0
fi

while true; do
  now=$(date -u +%s)
  next=$(( now - now % 86400 + HOUR * 3600 ))
  [ "$next" -le "$now" ] && next=$(( next + 86400 ))
  sleep $(( next - now ))
  backup || echo "Yedek ALINAMADI, ayrıntılar yukarıda. Önceki yedekler silinmedi." >&2
done
