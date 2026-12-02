#!/usr/bin/env bash
# usage (on the server): start-fixer.sh OWNER/REPO [--poll 180] [--max-attempts 2]
# Starts or refreshes the always-on automated PR fixer container (kompass-fixer-<repo>)
# with restart policy unless-stopped, using its own /work/.fixer/<repo> clone.
set -euo pipefail

repo="${1:?usage: start-fixer.sh OWNER/REPO [--poll 180] [--max-attempts 2]}"; shift
name="kompass-fixer-${repo##*/}"
cd "$(dirname "$0")"

image="$(docker image inspect -f '{{.Id}}' kompass-runner:local 2>/dev/null || true)"
if [ "$(docker inspect -f '{{.State.Running}} {{.Image}}' "$name" 2>/dev/null)" = "true $image" ]; then
  echo "fixer already running on current image: $name"
  exit 0
fi

docker rm -f "$name" >/dev/null 2>&1 || true
docker compose run -d --name "$name" runner --fixer "$repo" "$@" >/dev/null
docker update --restart unless-stopped "$name" >/dev/null
echo "fixer started: $name"
