#!/usr/bin/env bash
# Builds the production image and checks it the way Render runs it: a non-default PORT,
# a fresh data folder mounted at /var/data, then a restart with the same folder.
# Usage (repository root, Docker running): ./scripts/verify-container.sh
#   IMAGE=milf-studios:verify  skip the build when the image already exists (SKIP_BUILD=1)
#   DOCKERFILE=path            build from another Dockerfile (default ./Dockerfile)
#   E2E_SPECS="tests/e2e/…"    also run these Playwright specs against the container
#   E2E_GREP_INVERT=regex      skip tests that need the host console (they use a local database)
# The owner password is random, read from a private temp file, and never printed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${IMAGE:-milf-studios:verify}"
PORT="${VERIFY_PORT:-10000}"
NAME="milf-verify-$$"
DATA="$(mktemp -d)"
SECRET="$(mktemp)"
MODSECRET="$(mktemp)"
chmod 600 "$SECRET" "$MODSECRET"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -f "$SECRET" "$MODSECRET"; docker run --rm -v "$DATA:/d" ubuntu:24.04 rm -rf /d/db /d/media /d/.demo-seeded >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT
pass=0; fail=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; fail=$((fail + 1)); }
expect_status() { # name url status
  local got; got="$(curl -s -o /dev/null -w '%{http_code}' "$2")"
  [ "$got" = "$3" ] && ok "$1 ($got)" || bad "$1 (expected $3, got $got)"
}

if [ -z "${SKIP_BUILD:-}" ]; then
  docker build -f "${DOCKERFILE:-$ROOT/Dockerfile}" -t "$IMAGE" "$ROOT"
fi

# With E2E_SPECS, the container also gets the test-only remote media origin used by the
# Playwright suite, and COOKIE_SECURE=false because Playwright's API client does not send
# Secure cookies over plain http (Render serves HTTPS, where the default applies).
extra=()
if [ -n "${E2E_SPECS:-}" ]; then extra=(-e MEDIA_ALLOWED_ORIGINS=https://media.e2e.test -e COOKIE_SECURE=false); fi

start() {
  docker run -d --name "$NAME" -p "$PORT:$PORT" -e PORT="$PORT" "${extra[@]}" \
    -e RENDER_EXTERNAL_URL="http://127.0.0.1:$PORT" -v "$DATA:/var/data" "$IMAGE" >/dev/null
  local t=0
  until curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null; do
    sleep 1; t=$((t + 1))
    if [ "$t" -gt 300 ]; then docker logs "$NAME" | tail -40; bad "health within 300 s"; exit 1; fi
  done
  ok "health after ${t}s: $(curl -s "http://127.0.0.1:$PORT/api/health")"
}

echo "== First start on an empty disk (PORT=$PORT)"
start
docker logs "$NAME" 2>&1 | grep -q "First start: creating the database" && ok "demo catalog imported on first start" || bad "first-start import message"
B="http://127.0.0.1:$PORT"
expect_status "home page" "$B/" 200
expect_status "deep link /title/the-glass-harbor (refresh)" "$B/title/the-glass-harbor" 200
expect_status "deep link /watch/northbound-signal?episode=… (refresh)" "$B/watch/northbound-signal?episode=northbound-signal-s01e02" 200
curl -s "$B/title/the-glass-harbor" | grep -q '<div id="root">' && ok "deep link serves the app shell" || bad "deep link serves the app shell"
asset="$(curl -s "$B/" | grep -o '/assets/index-[^"]*\.js' | head -1)"
expect_status "hashed asset from a deep link base ($asset)" "$B$asset" 200
expect_status "missing asset is 404, not the app shell" "$B/assets/does-not-exist.js" 404
expect_status "missing API route is 404" "$B/api/does-not-exist" 404
expect_status "missing title API is 404" "$B/api/catalog/titles/does-not-exist" 404
expect_status "missing media file is 404" "$B/media/does-not-exist/video.mp4" 404
titles="$(curl -s "$B/api/catalog/home" | grep -o '"id":"[a-z0-9-]*"' | sort -u | wc -l)"
[ "$titles" -ge 5 ] && ok "demo catalog has playable titles ($titles ids)" || bad "demo catalog ($titles ids)"
curl -sI "$B/" | grep -qi "content-security-policy" && ok "CSP header present" || bad "CSP header"

echo "== Owner credential (hidden input via --password-stdin; never an argument)"
head -c 24 /dev/urandom | base64 | tr -d '/+=' > "$SECRET"
docker exec -i "$NAME" milf-studios-api set-owner-password --password-stdin < "$SECRET" >/dev/null && ok "set-owner-password" || bad "set-owner-password"
head -c 24 /dev/urandom | base64 | tr -d '/+=' > "$MODSECRET"
docker exec -i "$NAME" milf-studios-api set-moderator-password --password-stdin < "$MODSECRET" >/dev/null && ok "set-moderator-password" || bad "set-moderator-password"
docker exec "$NAME" milf-studios-api access-status | grep -q "Owner password:     set" && ok "access-status shows the owner password set" || bad "access-status"

if [ -n "${E2E_SPECS:-}" ]; then
  echo "== Playwright specs against the container: $E2E_SPECS"
  (cd "$ROOT" && BASE_URL="$B" E2E_OWNER_PASSWORD="$(cat "$SECRET")" E2E_MODERATOR_PASSWORD="$(cat "$MODSECRET")" E2E_MEDIA_ROOT="$DATA/media" \
    npx playwright test $E2E_SPECS --trace off ${E2E_GREP_INVERT:+--grep-invert "$E2E_GREP_INVERT"}) && ok "e2e specs against the container" || bad "e2e specs against the container"
fi

echo "== Browser checks, first run"
(cd "$ROOT" && BASE_URL="$B" OWNER_PASSWORD_FILE="$SECRET" node tests/container/check.mjs first) && ok "browser phase 1" || bad "browser phase 1"

echo "== Restart with the same data folder"
docker rm -f "$NAME" >/dev/null
start
docker logs "$NAME" 2>&1 | grep -q "First start" && bad "demo import ran again" || ok "no second demo import"
(cd "$ROOT" && BASE_URL="$B" OWNER_PASSWORD_FILE="$SECRET" node tests/container/check.mjs after-restart) && ok "browser phase 2 (persistence)" || bad "browser phase 2 (persistence)"

echo "== $pass passed, $fail failed"
[ "$fail" -eq 0 ]
