#!/usr/bin/env bash
# Docker acceptance on an isolated Compose project. It needs only Bash, curl and the Docker CLI on the host.
# The containers, networks, volume and secrets it creates belong to that project and are removed at the end.
set -euo pipefail
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME=remote-mcp-catalog-acceptance
export SECRETS_DIR=.secrets/acceptance
export GATEWAY_PORT="${ACCEPTANCE_PORT:-8932}"
KEY="acceptance-$(date +%s)"

step() { printf '\n### %s\n' "$1"; }
fail() {
  printf 'FAILED: %s\n' "$1" >&2
  exit 1
}
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker compose logs --no-color --tail 40 backend gateway || true; fi
  docker compose --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf ./.secrets/acceptance
  exit "$status"
}

[ ! -e ./.secrets/acceptance ] || fail '.secrets/acceptance is left over from an interrupted run; remove it first'
mkdir -p ./.secrets/acceptance
trap cleanup EXIT

step 'Build images and generate throwaway secrets'
docker build --quiet --target demo --tag "$COMPOSE_PROJECT_NAME-demo" .
# Runs as the calling user, so that the generated files are readable on Linux hosts too.
MSYS_NO_PATHCONV=1 docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
  --volume "$(pwd -W 2>/dev/null || pwd)/.secrets/acceptance:/out" --env SECRETS_DIR=/out \
  "$COMPOSE_PROJECT_NAME-demo" dist/scripts/setup-local.js
docker compose --profile tools build --quiet

step 'Start'
docker compose up --detach --wait --wait-timeout 60
docker compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'

step 'Runtime and exposure'
expected="$(sed -nE 's/^FROM node:([0-9.]+)-.*/v\1/p' Dockerfile)"
for service in gateway backend; do
  [ "$(docker compose exec -T "$service" node --version)" = "$expected" ] || fail "$service does not run Node $expected"
  [ "$(docker compose exec -T "$service" id -u)" != 0 ] || fail "$service runs as root"
done
backend_ports="$(docker inspect --format '{{range $port, $binding := .HostConfig.PortBindings}}{{$port}}{{end}}' "$(docker compose ps -q backend)")"
[ -z "$backend_ports" ] || fail 'the backend publishes a host port'
gateway_ip="$(docker inspect --format '{{range .HostConfig.PortBindings}}{{range .}}{{.HostIp}}{{end}}{{end}}' "$(docker compose ps -q gateway)")"
[ "$gateway_ip" = 127.0.0.1 ] || fail 'the gateway is not limited to loopback'
if docker compose exec -T gateway ls dist/fixtures >/dev/null 2>&1; then fail 'the gateway image contains fixtures'; fi
curl --fail --silent --max-time 5 "http://127.0.0.1:$GATEWAY_PORT/readyz"
foreign_host="$(curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' --header 'Host: evil.example.test' "http://127.0.0.1:$GATEWAY_PORT/mcp")"
[ "$foreign_host" = 403 ] || fail 'a foreign Host header was accepted'
printf '\nNode %s, non-root, loopback only, backend private, foreign Host refused.\n' "$expected"

step 'Workflow'
docker compose run --rm --no-deps -T demo workflow "$KEY"
before="$(docker compose exec -T backend node dist/scripts/read-project.js designer-a)"
echo "$before"

step 'Recreate the backend container and replay'
docker compose up --detach --force-recreate --no-deps --wait --wait-timeout 60 backend
docker compose run --rm --no-deps -T demo replay "$KEY"
after="$(docker compose exec -T backend node dist/scripts/read-project.js designer-a)"
[ "$before" = "$after" ] || fail "state changed: $after"
echo "Unchanged after recreation: $after"

step 'Backend stopped'
docker compose stop backend
docker compose run --rm --no-deps -T demo backend-down

step 'Public profile'
# The settings must be valid and the gateway must still refuse to start, because this issuer does not exist.
refusal="$(OAUTH_ISSUER=https://issuer.example.test/ PUBLIC_SECRETS_DIR="$SECRETS_DIR" \
  docker compose -f compose.public.yaml run --rm --no-deps -T gateway 2>&1 || true)"
grep -qF 'The issuer does not publish usable authorization server metadata.' <<<"$refusal" ||
  fail 'the public profile did not stop at issuer discovery'
echo 'The public settings are valid, and the gateway does not start without a real issuer.'

step 'Log redaction'
logs="$(docker compose logs --no-color backend gateway)"
[ -n "$logs" ] || fail 'there are no logs to inspect'
while IFS='=' read -r name value; do
  if grep -qF -- "$value" <<<"$logs"; then fail "$name appears in the logs"; fi
done < <(cat ./.secrets/acceptance/backend.env ./.secrets/acceptance/gateway.env ./.secrets/acceptance/client.env)
if grep -qE 'Demo note|designer-a|Bearer ' <<<"$logs"; then fail 'the logs contain a note, a principal or a credential'; fi
echo 'No secret, note or principal in the service logs.'

step 'Graceful stop'
docker compose stop gateway
[ "$(docker inspect --format '{{.State.ExitCode}}' "$(docker compose ps --all --quiet gateway)")" = 0 ] || fail 'the gateway did not stop cleanly'
echo 'The gateway stopped with exit code 0.'

printf '\nDOCKER ACCEPTANCE PASSED\n'
