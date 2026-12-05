#!/usr/bin/env bash
# MILF Studios project bootstrap. Safe to run any number of times:
#   - installs missing system packages when it can (Debian/Ubuntu with root or sudo),
#   - creates .env from .env.example only if .env is missing, and adds new settings
#     without changing existing values,
#   - installs pinned npm packages, builds the C++ API, applies database migrations,
#   - generates and imports the demo titles (DEMO_CONTENT=true),
# and never deletes settings, administrator accounts, database records, or media.
#
# Usage (from anywhere): ./scripts/bootstrap.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

say() { printf '\n==> %s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

printf '%s\n' 'MILF Studios | Development toolchain'

# ---- 1. System tools --------------------------------------------------------
need_apt=()
have() { command -v "$1" >/dev/null 2>&1; }
has_sqlite_dev() {
  [ -f /usr/include/sqlite3.h ] || [ -f /usr/local/include/sqlite3.h ] || [ -f /opt/homebrew/include/sqlite3.h ] ||
    { have pkg-config && pkg-config --exists sqlite3; }
}

for tool in git node npm c++ cmake ffmpeg; do
  if have "$tool"; then
    printf '%-8s %s\n' "$tool" "$(command -v "$tool")"
  else
    printf '%-8s %s\n' "$tool" 'Missing; install during project bootstrap.'
  fi
done

have git || need_apt+=(git)
have c++ || need_apt+=(build-essential)
have cmake || need_apt+=(cmake)
have pkg-config || need_apt+=(pkg-config)
have ffmpeg || need_apt+=(ffmpeg)
have fc-match || need_apt+=(fontconfig fonts-dejavu-core)
has_sqlite_dev || need_apt+=(libsqlite3-dev)

if [ ${#need_apt[@]} -gt 0 ]; then
  if have apt-get; then
    SUDO=""
    if [ "$(id -u)" -ne 0 ]; then
      if have sudo && sudo -n true 2>/dev/null; then SUDO="sudo"; else SUDO="ASK"; fi
    fi
    if [ "$SUDO" = "ASK" ]; then
      die "Missing packages: ${need_apt[*]}
Install them, then run this script again:
  sudo apt-get update && sudo apt-get install -y ${need_apt[*]}"
    fi
    say "Installing system packages: ${need_apt[*]}"
    $SUDO apt-get update -y
    DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y "${need_apt[@]}"
  else
    die "Missing tools: ${need_apt[*]}. Install them with your package manager (see README.md), then rerun."
  fi
fi

if ! have node || ! have npm; then
  die "Node.js 22.12 or newer is required. On Ubuntu:
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs"
fi
node_version="$(node -p 'process.versions.node')"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' ||
  die "Node.js $node_version is too old; MILF Studios needs 22.12 or newer (see README.md)."

# ---- 2. Settings ------------------------------------------------------------
if [ ! -f .env ]; then
  cp .env.example .env
  say 'Created .env from .env.example'
else
  added=0
  while IFS= read -r line; do
    case "$line" in ''|'#'*) continue ;; esac
    key="${line%%=*}"
    if ! grep -qE "^(export[[:space:]]+)?${key}=" .env; then
      [ $added -eq 0 ] && printf '\n# Added by scripts/bootstrap.sh on %s\n' "$(date -u +%Y-%m-%d)" >> .env
      printf '%s\n' "$line" >> .env
      added=$((added + 1))
    fi
  done < .env.example
  if [ $added -gt 0 ]; then say "Added $added new setting(s) to .env; existing values were kept."
  else say '.env already exists; left unchanged'; fi
fi

# Read settings (environment variables win over .env, as in the application).
env_value() {
  local key="$1" fallback="$2" value
  value="$(printenv "$key" 2>/dev/null || true)"
  if [ -z "$value" ]; then
    value="$(grep -E "^(export[[:space:]]+)?${key}=" .env | tail -n 1 | sed -E "s/^(export[[:space:]]+)?${key}=//; s/^[\"']//; s/[\"']$//")"
  fi
  printf '%s' "${value:-$fallback}"
}
resolve() { case "$1" in /*) printf '%s' "$1" ;; *) printf '%s/%s' "$ROOT" "${1#./}" ;; esac; }
DATABASE_PATH="$(resolve "$(env_value DATABASE_PATH ./var/data/milf-studios.sqlite3)")"
MEDIA_ROOT="$(resolve "$(env_value MEDIA_ROOT ./var/media)")"
DEMO_CONTENT="$(env_value DEMO_CONTENT true)"
mkdir -p "$(dirname "$DATABASE_PATH")" "$MEDIA_ROOT" "$ROOT/var/run"
printf 'Database: %s\nMedia:    %s\n' "$DATABASE_PATH" "$MEDIA_ROOT"

# ---- 3. Frontend dependencies (pinned in package-lock.json) ------------------
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  say 'Installing npm packages (npm ci)'
  npm ci --no-audit --no-fund
else
  say 'npm packages are up to date'
fi

# ---- 4. API build ------------------------------------------------------------
say 'Building the C++ API'
cmake -S server -B server/build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build server/build -j "$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"

# ---- 5. Database migrations ---------------------------------------------------
say 'Applying database migrations'
./server/build/milf-studios-api migrate

# ---- 6. Demo content ----------------------------------------------------------
if [ "$DEMO_CONTENT" = "true" ]; then
  say 'Preparing demo titles'
  ./scripts/generate-demo-media.sh
else
  say 'Skipping demo titles (DEMO_CONTENT is not true)'
fi

admins="$(./server/build/milf-studios-api list-admins | wc -l | tr -d ' ')"

say 'Bootstrap complete'
cat <<MSG
Start the site:            npm run dev
Then open:                 $(env_value APP_PUBLIC_URL http://127.0.0.1:5173)
Create an administrator:   npm run admin:create
MSG
if [ "$admins" = "0" ]; then echo "(No administrator exists yet.)"; else echo "Administrators: $admins"; fi
