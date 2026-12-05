#!/usr/bin/env bash
# Serves the bench catalog with a production build (the API serves dist/ itself), isolated
# from the development database: its own port, database and media root; no TMDB token and
# no daily catalog check, so no external service is in the measured path.
#
#   scripts/bench/serve.sh                     current build (server/build + dist/)
#   BUILD=var/bench/baseline-build scripts/bench/serve.sh   a saved build (milf-studios-api + dist/)
#   PORT=18600 BENCH_DIR=var/bench/catalog     defaults
set -euo pipefail
cd "$(dirname "$0")/../.."
dir=${BENCH_DIR:-var/bench/catalog}
if [[ -n "${BUILD:-}" ]]; then
  api="$PWD/$BUILD/milf-studios-api"; web="$PWD/$BUILD/dist"
else
  api="$PWD/server/build/milf-studios-api"; web="$PWD/dist"
fi
exec env API_PORT="${PORT:-18600}" WEB_ROOT="$web" DATABASE_PATH="$PWD/$dir/catalog.sqlite3" MEDIA_ROOT="$PWD/$dir/media" \
  TMDB_READ_ACCESS_TOKEN= DISCOVERY_SCHEDULE_ENABLED=false LOG_LEVEL="${LOG_LEVEL:-warn}" "$api" serve
