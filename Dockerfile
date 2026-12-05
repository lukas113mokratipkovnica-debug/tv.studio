# MILF Studios: one container that serves the website, the API and local media.
# Used by render.yaml (Render web service with a persistent disk); works on any Docker host.
#
#   docker build -t milf-studios .
#   docker run -p 8080:8080 -v milf-data:/var/data milf-studios
#
# It listens on 0.0.0.0:$PORT (Render sets PORT). On first start with an empty data
# folder it creates the database and imports the playable demo catalog baked into the
# image; later starts keep everything on the disk (accounts, edits, uploads, history).
#
# The image holds no passwords. Private access stays disabled until the owner sets one:
#   docker exec -it <container> milf-studios-api set-owner-password
# (On Render: open the service's Shell tab and run the same command.)

# ---- 1. Website (React + Vite) ----------------------------------------------------
FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts playwright.config.ts ./
COPY tests ./tests
COPY scripts/compress-assets.mjs scripts/lib-env.mjs ./scripts/
COPY web ./web
RUN npm run build:web

# ---- 2. API (C++20) ---------------------------------------------------------------
FROM ubuntu:24.04 AS api
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake pkg-config libsqlite3-dev libssl-dev tzdata \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY third_party ./third_party
COPY server ./server
RUN cmake -S server -B server/build -DCMAKE_BUILD_TYPE=Release \
 && cmake --build server/build -j"$(nproc)" \
 && ./server/build/milf-studios-tests

# ---- 3. Demo catalog media (original, generated with FFmpeg; no downloads) -------------
FROM ubuntu:24.04 AS demo
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core fontconfig \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY demo ./demo
COPY scripts/generate-demo-media.sh ./scripts/
RUN DEMO_BUILD_DIR=/demo ./scripts/generate-demo-media.sh --media-only

# ---- 4. Runtime -------------------------------------------------------------------
FROM ubuntu:24.04
# ffmpeg is used by `milf-studios-api import` and Owner Panel uploads (stills, captions).
RUN apt-get update \
 && apt-get install -y --no-install-recommends libsqlite3-0 libssl3 tzdata ffmpeg ca-certificates tini util-linux \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --create-home milf \
 && mkdir -p /var/data && chown milf:milf /var/data
WORKDIR /app
# The API finds its folder through server/CMakeLists.txt (MILF_STUDIOS_ROOT).
COPY --from=api /src/server/CMakeLists.txt ./server/CMakeLists.txt
COPY --from=api /src/server/build/milf-studios-api /usr/local/lib/milf-studios/milf-studios-api
# Wrapper: fixes the data folder's owner and always runs the program as "milf", including
# console commands typed in the hosting Shell (which runs as root).
COPY --chmod=755 deploy/docker/milf-studios-api /usr/local/bin/milf-studios-api
COPY --from=web /src/dist ./dist
# Imported once, into an empty data folder (see the wrapper; SEED_DEMO_CONTENT=false skips it).
COPY --from=demo /demo ./demo

# CineJoy collector for the daily catalog check (DISCOVERY_COLLECTOR_COMMAND; README,
# "Daily catalog check"): Node.js, playwright-core and a headless Chromium shell. It
# reads metadata only. Build with --build-arg CINEJOY_COLLECTOR=false to leave it out
# (about 300 MB smaller). If the browser download fails, the image still builds and each
# check reports "No browser could be started" in the Owner Panel.
ARG CINEJOY_COLLECTOR=true
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY --from=web /src/node_modules/playwright-core ./node_modules/playwright-core
COPY scripts/cinejoy-collect.mjs ./scripts/cinejoy-collect.mjs
COPY scripts/import-big-buck-bunny.mjs ./scripts/import-big-buck-bunny.mjs
RUN if [ "$CINEJOY_COLLECTOR" = "true" ]; then \
      node node_modules/playwright-core/cli.js install --with-deps --only-shell --no-progress chromium \
      || echo "WARNING: the CineJoy collector browser could not be installed; daily checks will report it."; \
      rm -rf /var/lib/apt/lists/*; \
    fi

ENV MILF_STUDIOS_ROOT=/app \
    APP_ENV=production \
    BIND_ADDRESS=0.0.0.0 \
    PORT=8080 \
    WEB_ROOT=/app/dist \
    DATABASE_PATH=/var/data/db/milf-studios.sqlite3 \
    MEDIA_ROOT=/var/data/media \
    COOKIE_SECURE=true \
    TRUST_PROXY=true \
    LOG_LEVEL=info

# Starts as root only long enough for the wrapper to fix the disk's owner, then runs as milf.
EXPOSE 8080
VOLUME ["/var/data"]
ENTRYPOINT ["/usr/bin/tini", "--", "milf-studios-api"]
CMD ["serve"]
