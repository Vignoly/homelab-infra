#!/bin/bash
# Example sync: copy the declared files from /srv/stacks and the dashboard config into this repo,
# then commit and push when something changed. Adapt the host and repo to your own git server.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE="${REMOTE:-http://127.0.0.1:3300/homelab/homelab.git}"
TOKEN_FILE="${TOKEN_FILE:-$HOME/.config/homelab/forgejo-token}"

for s in arr audiobookshelf executor forgejo gatus glances homepage jellyfin libation nextcloud searxng; do
  mkdir -p "$REPO/stacks/$s"
  [ -f "/srv/stacks/$s/docker-compose.yml" ] && cp "/srv/stacks/$s/docker-compose.yml" "$REPO/stacks/$s/"
done
for f in services.yaml settings.yaml widgets.yaml bookmarks.yaml docker.yaml proxmox.yaml custom.css custom.js; do
  [ -f "/srv/stacks/homepage/config/$f" ] && cp "/srv/stacks/homepage/config/$f" "$REPO/homepage/"
done

cd "$REPO"
git add -A
git diff --cached --quiet && { echo "no changes"; exit 0; }
git -c user.name="homelab-sync" -c user.email="sync@localhost" commit -q -m "sync: $(date -u +%Y-%m-%dT%H:%MZ)"
TOKEN="$(cat "$TOKEN_FILE")"
git push -q "${REMOTE/\/\//://homelab:${TOKEN}@}" main
echo "pushed $(git rev-parse --short HEAD)"
