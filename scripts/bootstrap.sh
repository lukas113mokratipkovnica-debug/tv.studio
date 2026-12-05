#!/usr/bin/env bash
# Project bootstrap: check the toolchain, create .env and local data directories.
# Safe to run repeatedly.
set -eu

cd "$(dirname "$0")/.."

printf '%s\n' 'MILF Studios | Development toolchain'
for tool in git node npm c++ cmake ffmpeg; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf '%-8s %s\n' "$tool" "$(command -v "$tool")"
  else
    printf '%-8s %s\n' "$tool" 'Missing; install during project bootstrap.'
  fi
done

if [ ! -f .env ]; then
  cp .env.example .env
  printf '%s\n' 'Created .env from .env.example'
else
  printf '%s\n' '.env already exists; left unchanged'
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

mkdir -p "$(dirname "$DATABASE_PATH")" "$MEDIA_ROOT"
printf 'Database: %s\nMedia:    %s\n' "$DATABASE_PATH" "$MEDIA_ROOT"
