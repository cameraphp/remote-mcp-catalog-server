#!/usr/bin/env bash
# Builds release/remote-mcp-catalog-<commit>.tar.gz and its SHA-256 from the current commit. It needs Bash, Git and Docker.
# The archive holds compiled code and production dependencies for a host that runs the pinned Node without Docker.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -z "$(git status --porcelain)" ] || { echo 'The working tree has changes; commit them first.' >&2; exit 1; }
commit="$(git rev-parse HEAD)"
name="remote-mcp-catalog-$commit"
mkdir -p release

# The build context is the commit itself, so untracked and ignored files cannot get in.
git archive --format=tar "$commit" |
  docker build --quiet --platform linux/amd64 --target release --output "type=tar,dest=release/$name.tar" - >/dev/null
gzip --no-name --force "release/$name.tar"

# Both programs must load from the archive alone, with the pinned Node and no network. Without settings they refuse to run.
image="$(sed -nE 's/^FROM (node:[^ ]+) AS base$/\1/p' Dockerfile)"
output="$(docker run --rm --interactive --network none --user node "$image" sh -c '
  mkdir /tmp/app && cd /tmp/app && tar -xzf - || exit 9
  node dist/apps/mcp/main.js; node dist/apps/mock-backend/main.js; true' <"release/$name.tar.gz")"
[ "$(grep -c '"event":"startup_failed","error":"[A-Z_]* is required' <<<"$output")" = 2 ] ||
  { echo 'The archive does not run on the pinned Node.' >&2; exit 1; }

(cd release && sha256sum "$name.tar.gz" | tee "$name.tar.gz.sha256")
