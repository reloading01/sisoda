#!/bin/sh
# Deploys origin/main when it has moved: backup, fast-forward, rebuild. Run by sisoda-deploy.timer.
set -eu
cd "$(dirname "$0")/.."

# The last commit that came up successfully; a failed build is retried on the next run.
state=.git/sisoda-deployed

# The front Caddy belongs to another project; put Sisoda's site blocks back if an edit there dropped them.
edge_file=$(sed -n 's/^EDGE_CADDYFILE=//p' .env)
edge_site=$(sed -n 's/^EDGE_SITE_FILE=//p' .env)
edge_container=$(sed -n 's/^EDGE_CADDY_CONTAINER=//p' .env)
if [ -n "$edge_file" ] && ! grep -qxF "$(head -n 1 "$edge_site")" "$edge_file"; then
  { echo; cat "$edge_site"; } >> "$edge_file"
  docker exec "$edge_container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
  echo "Öndeki Caddy'de Sisoda blokları yoktu, geri eklendi."
fi

git fetch --quiet origin main
target=$(git rev-parse origin/main)
deployed=$(cat "$state" 2>/dev/null || true)
[ "$deployed" = "$target" ] && exit 0

echo "Yeni sürüm: $(git log -1 --format='%h %s' "$target")"

# Only these paths end up in the images or the running configuration; a commit that touches
# nothing else (docs, tests, the Android and desktop apps) is fast-forwarded without restarting
# anything, so people in voice don't see a reconnect.
runtime='^(apps/(api|web)/|packages/|package\.json|package-lock\.json|tsconfig\.base\.json|docker-compose\.yml|deploy/(Caddyfile|compose\.proxied\.yml|backup\.sh))'
if [ -n "$deployed" ] && ! git diff --name-only "$deployed" "$target" | grep -Eq "$runtime"; then
  git merge --ff-only --quiet "$target"
  echo "$target" > "$state"
  echo "Uygulama dosyası değişmedi, yeniden başlatma yok: $(git log -1 --format='%h %s')"
  exit 0
fi

# Back up before migrations run, once per new commit (not again on a retry).
if [ "$(git rev-parse HEAD)" != "$target" ] && docker compose ps --status running --services | grep -qx backup; then
  docker compose exec -T backup /bin/sh /backup.sh now
fi
git merge --ff-only --quiet "$target"
# Images are built before any container stops; Caddy holds requests while the API restarts.
docker compose build --quiet
docker compose up -d --remove-orphans
echo "$target" > "$state"
echo "Yayında: $(git log -1 --format='%h %s')"
