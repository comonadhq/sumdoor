#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
root=$(pwd -P)
logs=.cache/dev-bootstrap
api=http://localhost:3502
dashboard=http://localhost:3501
owner=owner@sumdoor.localhost

refuse() {
  printf 'dev-bootstrap refused, nothing started: %s\n' "$1" >&2
  exit 2
}

fail() {
  printf 'dev-bootstrap: %s\n' "$1" >&2
  exit 1
}

answers() {
  curl -fsS -o /dev/null --max-time 10 "$1" 2>/dev/null
}

wait_until() {
  local what=$1 seconds=$2
  shift 2
  local deadline=$((SECONDS + seconds))
  until "$@" >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$deadline" ] || fail "$what did not answer within ${seconds} s"
    sleep 1
  done
}

start() {
  local app=$1 url=$2
  answers "$url" && return 0
  (cd "apps/$app" && nohup bun run dev </dev/null >"$root/$logs/$app.log" 2>&1 &)
}

lane=$(sed -n 's/^SUMDOOR_STACK_LANE=//p' .env 2>/dev/null || true)
[ -z "$lane" ] ||
  refuse ".env belongs to lane $lane (SUMDOOR_STACK_LANE=$lane), and dev-bootstrap runs only the shared default stack; move .env aside first"
for tool in git supabase bun curl; do
  command -v "$tool" >/dev/null 2>&1 || refuse "$tool is not installed"
done
[ -d node_modules ] || refuse "node_modules is missing; run bun install first"
dirs=$(git rev-parse --path-format=absolute --git-dir --git-common-dir 2>/dev/null) ||
  refuse "this folder is not a git checkout"
[ "$(printf '%s\n' "$dirs" | sed -n 1p)" = "$(printf '%s\n' "$dirs" | sed -n 2p)" ] ||
  refuse "this checkout is a linked git worktree, and the shared default stack runs only from the main checkout; run bun run stack:new <lane> here"
docker_installed=true
command -v docker >/dev/null 2>&1 || docker_installed=false
if [ "$docker_installed" = false ]; then
  command -v apt-get >/dev/null 2>&1 && [ "$(id -u 2>/dev/null)" = 0 ] ||
    refuse "docker is not installed, and only root with apt-get can install it here; install Docker, then run this again"
elif ! docker info >/dev/null 2>&1; then
  command -v dockerd >/dev/null 2>&1 ||
    refuse "the Docker daemon is not running and dockerd is not installed; start Docker, then run this again"
fi

mkdir -p "$logs"
if [ "$docker_installed" = false ]; then
  { apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io; } >"$logs/apt-get.log" 2>&1 ||
    fail "apt-get could not install docker.io (log $logs/apt-get.log)"
fi
if ! docker info >/dev/null 2>&1; then
  command -v dockerd >/dev/null 2>&1 || fail "docker.io installed no dockerd"
  (nohup dockerd </dev/null >"$logs/dockerd.log" 2>&1 &)
  wait_until "the Docker daemon (log $logs/dockerd.log)" 60 docker info
fi
(cd packages/supabase && supabase start) || fail "supabase start exited $?"
status=$(cd packages/supabase && supabase status -o env) || fail "supabase status exited $?"
printf '%s\n' "$status" | bun --no-env-file tooling/stack/render.ts bootstrap-env || exit 1
for dir in apps/*/; do
  [ -f "${dir}package.json" ] || continue
  [ -e "${dir}.env" ] || [ -L "${dir}.env" ] || ln -s ../../.env "${dir}.env"
done

start api "$api/health"
start dashboard "$dashboard"
wait_until "the api at $api/health (log $logs/api.log)" 60 answers "$api/health"
wait_until "the dashboard at $dashboard (log $logs/dashboard.log)" 180 answers "$dashboard"

value() {
  printf '%s\n' "$status" | sed -n "s/^$1=\"\(.*\)\"\$/\1/p"
}
sign_in=$(SUPABASE_URL=$(value API_URL) SUPABASE_SECRET_KEY=$(value SECRET_KEY) \
  bun --no-env-file tooling/auth/sign-in-link.ts "$owner" "$dashboard") ||
  fail "sign-in-link for $owner exited $?"
db=$(value DB_URL)
db=${db#*@}
cat <<EOF
default stack · project sumdoor
  dashboard  $dashboard
  sign-in    $sign_in
  api        $api
  supabase   $(value API_URL)
  db         ${db%%/*}
  studio     $(value STUDIO_URL)
  mailpit    $(value MAILPIT_URL)
  logs       $logs/
EOF
