# CLAUDE.md: guidance for future sessions

## Language requirement (mandatory)
Write **all** project-authored material in **English (en-US)**: public pages, admin
screens, accessibility labels, metadata, movie and episode descriptions, demo captions,
code identifiers, comments, logs, CLI messages, API errors, tests, reports, configuration
examples, and README.md. The document language is `<html lang="en-US">`; format numbers
and dates with the `en-US` locale (see `web/src/lib/format.ts`). Times shown in the admin
dashboard are UTC.

## Brand
- Name: MILF Studios. Future production URL: https://tv.milf-studios.com
- Exact footer credits: `Developed by Lucas`, and `Special credits to MILF Community` as the
  very last line of the footer (`web/src/components/Footer.tsx`; tests check both)
- Colors: midnight `#080E16` background, ice-blue `#8EDFFF` accents, cool-white `#EFF8FF` text.
  Restrained glow only on primary actions and focus states. Transitions 150–220 ms,
  opacity/transform only, and respect `prefers-reduced-motion`. Deliberate exceptions:
  header slide 240 ms, the search field's clip reveal 280 ms, and the scroll reveal
  (~0.5 s with a 2.5 px blur). Silver (`--edge`) is the edge light on floating surfaces.

## Floating header, search, scroll reveal (do not break)
- Header (`Header.tsx`, `lib/autoHideHeader.ts`): fixed and inset, safe-area aware; hides
  after 28 px down, shows after 10 px up, always visible near the top, while search is open
  (`.is-searching`) or with `:focus-within`. Only `data-hidden` is toggled; CSS animates
  transform/opacity. Content offsets by `--masthead-space`; the home hero and title page
  run under it.
- Search (`HeaderSearch.tsx`): the magnifier (`nav-search`) is anchored at the upper right
  and never moves; the field's right edge stays on it and its left edge travels left
  (`clip-path`, 280 ms, shadow + ice-blue edge light, no scaling). The icon is the right
  end of the open field; results share the same right edge. Mouse hover opens without
  focus and closes on leave unless focus is in the field or text is typed; click/tap
  opens and focuses in the same gesture (`flushSync`, needed for the iPhone keyboard).
  Requests are aborted and sequenced so stale responses never win. Escape returns focus
  to the icon; an outside tap closes. Must fit at 320 px (input, clear, close, icon).
- Scroll reveal (`lib/reveal.ts`, `[data-reveal]` in styles.css): one shared
  IntersectionObserver, a 64–80 px band, one layout read per block at mount, never on the
  hero, footer, player or dialogs; focus reveals at once; reduced motion disables it.
- Hero focal point: `backdropFocus` (`{x, y}` percent) from `title.json` or the owner
  PATCH, stored in `titles.backdrop_focus` (migration 5); Stage and the title page use it as
  `--focus-x/--focus-y`.
- Tests: `tests/e2e/header.spec.ts`, `tests/e2e/header-mobile.spec.ts`.

## Hidden Private Access entrance (do not break)
Only the **F** in the header wordmark opens the **Private Access** dialog: double-click
(mouse), double-tap (touch), or Enter/Space when focused. A single click/tap does nothing;
M, I, L, and "Studios" never open it. The dialog has one password field and no role
selector: the server decides the role from the password and sends the browser to the
Owner Panel (`/owner`) or the Moderator Panel (`/moderator`); wrong passwords get one
generic message. `/admin` shows the same form for bookmarks. Keep the wordmark visually
continuous (same font run, no horizontal padding), keep `touch-action: manipulation` on
the F only, and never add private links to public navigation. Implementation:
`web/src/components/Wordmark.tsx`, `web/src/private/`; tests: `tests/e2e/private.spec.ts`,
`tests/e2e/owner.spec.ts`, `tests/e2e/mobile.spec.ts`, and `tests/e2e/header*.spec.ts`
(F after closing search).

## First-visit intro (do not break)
`web/src/lib/intro.ts` (main bundle) decides before React renders: public pages only, once
per browser profile via the stable localStorage key `milfStudios.introSeen` (written when it
starts; storage errors mean no intro). It owns the lock (`inert` on `#root`, scroll/keys
blocked, media paused), the 10 s deadline (2.6 s reduced motion), Skip/Escape and cleanup.
The scene (`web/src/intro/`) is a lazy chunk requested only when the intro plays. Tests set
the flag through `storageState` in `playwright.config.ts`; `tests/e2e/intro.spec.ts` opts out.
The two studio credits appear lower left during the 5.80–8.40 s hold (`.intro-credits`,
first "Developed by Lucas", then "Special credits to MILF Community") and fade with the
scene from 8.4 s; reduced motion shows them still.

## Studio credits and signature (do not break)
- Exact credits everywhere: `Developed by Lucas` and `Special credits to MILF Community`.
  Footer: wordmark, the slogan `Press play. Feel the frame.` beneath it, the copyright on
  its own line (no tagline), and "Special credits to MILF Community" as the last line.
- Floating signature: one scheduler (`web/src/lib/signature.ts`, created once in
  `main.tsx`) and one component (`components/StudioSignature.tsx`, mounted beside the
  router). Eligible browsing time only: 60–90 s, type both lines, hold 2 min, fade 400 ms,
  then a new 5–8 min delay. Paused and hidden for a hidden tab, the intro, `/watch` or
  any playing media, fullscreen, private panels, open dialogs and active search; time is
  counted in clamped steps so no missed cycles fire. Decorative (`aria-hidden`), no
  pointer events, safe-area aware, lifts above `[data-bottom-dock]`, hides while the
  footer credits are in view; reduced motion shows complete lines.
- Tests: `tests/e2e/signature.spec.ts` (Playwright `page.clock`, `Math.random` pinned).

## Catalog sync (do not break)
- One import path: `DiscoveryService::apply()` (server/src/discovery.cpp) serves the 04:00
  Europe/Zagreb schedule, owner "Run now", `sync-now`, feed, collector and CSV alike.
- CineJoy is read only through `scripts/cinejoy-collect.mjs` (public pages, headless
  browser, metadata only). Never read or reuse CineJoy's access key, stream links, player
  pages or images. Keys are `tmdb:<kind>:<id>` (episodes `tmdb:series:<id>:s<S>e<E>`).
- Every listed title is compared with the catalog, also on the first run; known candidates
  are reconciled with the catalog, but owner decisions are never changed.
- Discovered titles publish only after an approved source, confirmed rights and a passed
  playback check (`publication.cpp`). Release date, `first_discovered_at` and
  `published_at` stay separate. Public catalog JSON is `no-cache` + ETag.
- Tests: `server/tests/test_main.cpp` (sync scenarios), `tests/e2e/sync.spec.ts`.

## Artwork from TMDB (do not break)
- `server/src/artwork.cpp`: posters, backdrops, episode stills looked up by the title's stable
  ID (`titles.external_key`, `tmdb:movie:<id>` / `tmdb:series:<id>`), never by name; the TMDB
  record must match the title (normalized name, year within one) or the placement goes to
  review. One row per placement in `artwork` (migration 7): status, provider, source URL,
  attribution, reuse status, content hash, `locked`. Owner artwork and locked rows are never
  replaced by a sync. Originals are stored once per hash in `MEDIA_ROOT/artwork/originals/`.
- Token: `TMDB_READ_ACCESS_TOKEN` (server only, Bearer). Never log it, return it from the API,
  put it in the web bundle or commit it; `.env.example` keeps it empty; `render.yaml` uses
  `sync: false`. Tests use a fixture server and set it empty (`scripts/run-e2e.mjs`).
- `titles.source_page_url` is the listing page (reference only); playback stays in
  `media_sources` / `remote_sources`. Never use CineJoy images.
- Tests: `server/tests/test_main.cpp` (artwork_*, stable_ids_keep_a_remake_apart_from_the_original).

## Big Buck Bunny, the first verified film (do not break)
- `scripts/import-big-buck-bunny.mjs` (`npm run import:big-buck-bunny`; Render Shell:
  `node /app/scripts/import-big-buck-bunny.mjs`) downloads the official Blender zip and
  press kit, checks pinned sizes and SHA-256, ffprobes the film, then runs
  `milf-studios-api import --preserve-owner-edits`. Staging sits next to the database;
  the film lives only in `MEDIA_ROOT/library/big-buck-bunny/` (never Git, never the image,
  never at startup). A repeat run is a no-op ("Already imported and verified").
- The importer copies H.264 and converts other audio to AAC; `video.tmp.mp4` is renamed into
  place only when complete, so a failed import keeps the last working copy.
- `titles.credits` (migration 8, JSON) is shown on the title page (`film-credits`), apart from
  the footer. License CC BY 3.0; keep the Blender Foundation attribution.
- Tests: `server/tests/test_main.cpp` (reimport_keeps_owner_edits_and_stores_credits).

## Private access rules
- Private access is disabled until a password is set with `set-owner-password` /
  `set-moderator-password` (hidden prompt or `--password-stdin`; never an argument).
- Every `/api/ops/*` (owner and moderator) and `/api/owner/*` (owner only) route checks
  the session and role on the server; return only the fields each role needs.
- Never claim the audit log identifies an individual moderator: it records the role and
  a non-secret session ID only.
- Never put passwords in source, examples, browser storage, logs, screenshots, or Git.

## Layout
- `server/` C++20 API (CMake). cpp-httplib, nlohmann/json, Argon2 are vendored and pinned in
  `third_party/` (see `third_party/VERSIONS.md`); SQLite is the system library.
  Every SQL value goes through prepared-statement `bind()`. Schema changes are new entries
  in `server/src/migrations.cpp` (never edit an applied migration).
- `web/` React + TypeScript + Vite frontend (Vite root is `web/`, output `dist/`).
- `demo/` demo catalog text; `scripts/generate-demo-media.sh` renders the media.
- `scripts/` bootstrap, dev stack, e2e runner, load test.
- `deploy/` nginx site and systemd unit for production; `Dockerfile` + `render.yaml` for Render
  (README, "Deploy from GitHub to Render"; check the image with `scripts/verify-container.sh`).
  In production the API serves `dist/` itself (`WEB_ROOT`) with the CSP and gzip assets.
- `var/` (gitignored) local database, media, demo build, test runs.

## Commands (run from the repository root)
- `./scripts/bootstrap.sh`: idempotent setup (safe to rerun; preserves data).
- `npm run dev`: start API (8080) + Vite (5173); `npm run stop` to stop.
- `npm run build`: build API and production frontend.
- `npm test`: C++ unit tests + Playwright functional tests (isolated database).
- `npm run load-test`: load test against an isolated instance.
- `npm run access:owner` / `npm run access:moderator`: set or rotate a Private Access
  password (hidden input; ends that role's sessions). `npm run access:status` shows state.

## Rules
- Never commit `.env`, real passwords, or media in `imports/`.
- Tests always use an isolated database (`scripts/run-e2e.mjs`, `scripts/load-test.mjs`).
  The e2e API listens on `TEST_API_PORT` (default 18080): stop any other server on that port
  first, or set another port, or sign-in tests hit the wrong database.
- Keep README.md, `.env.example`, `.env.production.example`, and the code consistent.
