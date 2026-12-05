# MILF Studios: test report

Date: 2026-12-05. Branch: `claude/milf-studios-cloud-setup-ld698x`. Everything below ran in
the Claude Code cloud workspace (Linux, Chromium 1.63 build) against **isolated test
instances**: a temporary database and media folder under `var/test/`, and random owner and
moderator passwords that exist only in the test process's memory.

## Summary

| Check | Result |
|---|---|
| C++ unit tests (`npm run test:unit`) | **26 passed**, 0 failed |
| Playwright functional tests (`npm run test:e2e`) | **57 passed**, 0 failed (desktop Chromium + iPhone 13 profile on Chromium) |
| Production build (`npm run build`) | Passes (`tsc` strict, Vite, gzip assets) |
| `npm audit` | 0 vulnerabilities |
| Vendored C++ libraries | `sha256sum -c third_party/SHA256SUMS`: all OK |
| Docker image (`docker build .`) | Builds (778 MB, mostly FFmpeg); the build runs the 26 unit tests; container smoke test passed (below) |
| Load test, API and HLS (bounded, 10 → 100 users) | 0% errors at every level (tables below) |
| Mobile home CLS, before → after | 0 → 0 |

## Blocked or awaiting verification

| Item | Status | Why |
|---|---|---|
| WebKit / Safari engine | **Not run** | WebKit is not installed in the workspace. The mobile tests use the iPhone 13 profile (size, touch, mobile user agent) on Chromium. Run `MOBILE_BROWSER=webkit npm run test:e2e` on a machine with WebKit. |
| Physical iPhone | **Awaiting owner test** | Double-tap on F, Private Access with Safari password autofill, native HLS playback, captions, full screen, and the bottom tab bar under the home indicator need a real device. |
| Production host (Render or Ubuntu + nginx) | **Awaiting owner deployment** | No live deployment or DNS changes were made. Check `Secure` cookies, HSTS, HTTPS, Render's `X-Forwarded-For` behavior and the persistent disk after deploying (README 4.6 and 4.8). |
| nginx configuration | **Not run against nginx** | nginx is not installed in the workspace; the file was reviewed, not executed (`nginx -t` on the server). |
| Remote CDN sources | Emulated | Owner-supplied HTTPS sources were tested with a fictional origin (`https://media.e2e.test`) served by request interception, including a long encoded signed URL and byte ranges. Real CDN CORS and token expiry need the owner's CDN. |
| Passkeys | Not implemented (decision) | See README, "Private Access Setup → Security notes". |

## Deployment checks (Docker image used by `render.yaml`)

Built in the workspace with `docker build`. The workspace's HTTPS proxy needed its CA
certificate and host networking for `npm ci`; that was added only in a scratch copy of the
Dockerfile, so the committed Dockerfile is what Render builds. The container was run the
way Render runs it (`PORT` set by the host, a persistent disk at `/var/data` that is
**owned by root**):

- `/api/health` → `{"schemaVersion":3,"status":"ok"}`; migrations 1 to 3 applied on the empty disk.
- `/title/anything` → the website (SPA fallback); headers include the CSP,
  `X-Frame-Options: DENY`, and HSTS; the entry script is sent gzip (107,495 bytes).
- `access-status` → both passwords `NOT SET` (private access disabled on a new deployment).
- `set-owner-password --password-stdin` through `docker exec` (as root, like Render's
  Shell) → set; the database files on the disk are owned by `milf`, and the server
  process runs as `milf` (only `tini` runs as root).
- Sign-in returns `milf_private_session=…; Path=/api; HttpOnly; SameSite=Strict; Max-Age=43200; Secure`.
- The password does not appear in the container log.

Not verified: Render itself (its build machines, disk mount, Shell, and proxy headers).

## Bugs found and fixed

Observed bugs are problems seen while exercising the journeys. Each has a regression test.

| # | Symptom (observed) | Cause | Fix | Verification |
|---|---|---|---|---|
| 1 | On a 390 px phone the player page squeezed the title to one word per line and pushed the video halfway down the screen (`docs/screenshots/before/player-390.png`). | The site header and a button row sat above the video on the watch page. | Video-first watch page: the player sits at the top, full width, and the title and controls are inside it. | `mobile.spec.ts` "tap to open a title and play it" checks that the stage is at y ≤ 1 and full width, and that every control fits. |
| 2 | A missing or offline video showed "This video format is not supported." | Media error code 4 was mapped to a format message, but browsers also report network 404s as code 4. | Code 4 now says the source could not be loaded; Try Again and Try Source N are offered. | `playback.spec.ts` "a missing source …" checks `data-code="media_source"`, that no "format" wording appears, and that Try Again recovers. |
| 3 | When HLS segments stopped arriving, the player sat on a frozen frame forever with a spinner. | Nothing watched for stalls; hls.js retried silently. | Stall watchdog (20 s, `?stall=` for tests) shows an error with Try Again, and the engine is stopped. | `playback.spec.ts` "stalled HLS …" hangs `.ts` requests and expects the error, then a recovery. |
| 4 | After a playback error, hls.js kept downloading behind the error overlay, and the overlay disappeared when it later recovered on its own. | The error path set the state but did not stop the engine. | `fail()` stops loading and pauses before showing the error. | Same tests as 2 and 3 (the overlay stays until Try Again). |
| 5 | Double-tapping F on a phone opened the Private Access dialog, and it closed again immediately. | The second tap's trailing `click` landed on the dialog's backdrop. | The backdrop closes only for a press that starts on it. | `mobile.spec.ts` "double-tap on F opens Private Access …". |
| 6 | Pressing Escape and then Space quickly on the focused F left the dialog closed (intermittent). | The dialog's `close` event arrives as a later task and undid the new open. | Each open gets its own ID; a late close from an earlier dialog is ignored. | `private.spec.ts` "keyboard: focus F and press Enter or Space": 24/24 passes when repeated, previously failed 2 of 3. |
| 7 | On a phone, captions were drawn underneath the player's control bar. | Native cues sit at the bottom of the video, where the controls are. | While controls are shown, cues move above the bar; they return when the controls hide. | `mobile.spec.ts` checks that the cue line is above the controls' top edge. |
| 8 | In single-service hosting the site sent 344 kB of uncompressed JavaScript (mobile FCP 2.5 s vs 1.1 s). | The C++ static file server does not compress. | The build writes `.gz` copies; the API serves them to clients that accept gzip, with `Vary: Accept-Encoding`. | `private.spec.ts` "built assets are sent gzip-compressed …"; mobile metrics below. |
| 9 | The nginx site served HTML without a Content Security Policy and capped every `/api/` body at 64 KB (artwork uploads would fail behind nginx). | nginx served `dist/` itself, with its own header list. | nginx now forwards the website to the API (one header source) and allows 11 MB only on `/api/owner/`. | Reviewed; the API's headers are checked by `private.spec.ts` "private responses are never stored …". Not run against nginx (see above). |
| 10 | (Found while testing the Docker image.) With a disk mounted owned by root, as Render does, the API could not create its database, and console commands run in the hosting Shell (as root) would create root-owned files the server cannot write. | The image ran as a non-root user with no ownership fix-up. | A small wrapper (`deploy/docker/milf-studios-api`) fixes the data folder's owner and always runs the program as `milf`. | Container smoke test above with a root-owned disk. |

Improvements chosen (not observed bugs): the CineJoy-style redesign, Private Access with
two roles, the Owner and Moderator Panels, incident queue, activity log, owner catalog
management with remote sources, a database backup before migrating, log redaction
(control characters and secrets), re-imports that keep Owner Panel changes, the
Dockerfile and Render blueprint.

## CineJoy reference: observed → implemented → tested

CineJoy was inspected on 2026-12-05 (desktop 1440×900 and iPhone 13 profile). Its stream
hosts and tokens were never requested and nothing from it is stored in our database.

| Observed on CineJoy | MILF Studios implementation | How it was tested |
|---|---|---|
| Floating pill navigation (desktop), bottom tab bar (mobile) | `Header.tsx`: pill nav ≥ 768 px, tab bar on phones; no private links | `browse.spec.ts` (aria-current, no `/owner`/`/moderator`/admin links), `mobile.spec.ts` (tab bar visible, pill hidden) |
| Full-bleed hero with meta row, synopsis, Play + More Info | `HomePage.tsx` hero: rating badge, meta row, **Watch Now / Resume** (from saved progress), Details | `playback.spec.ts` "Watch Now plays …", screenshots |
| Rows with scroll buttons, 2:3 posters | `Row.tsx` (poster and landscape variants, See All) | `mobile.spec.ts` swipe test, screenshots |
| Live search with a large rounded input | `/search?q=`, input synced to the URL, autofocus with a mouse | `browse.spec.ts` journey home → search → movie → play; Back keeps the query |
| Title page: info card with runtime and "Ends at" | `TitlePage.tsx` info card ("Ends at 9:02 AM", en-US) | `browse.spec.ts` |
| Episodes: season select, Oldest/Newest, landscape stills with E# and duration chips | Episode grid with E# badge, duration chip, progress, Watched / Up next | `browse.spec.ts` (Newest ordering), `playback.spec.ts` (Next Episode label) |
| Separate full-screen watch route | `/watch/:titleId?episode=` with a video-first layout | All playback tests |
| Error page with a code and Try Again | `ErrorState` with code, Try Again, Go Home | `playback.spec.ts` unavailable title and retry |
| Player controls, subtitles, source selection, next episode (not verifiable on CineJoy) | Own player: CC menu, source menu with automatic fallback, next-episode button and Up Next overlay | `playback.spec.ts` captions, remote source fallback, up-next, episode switching |

## Private access and permissions (tested)

`tests/e2e/private.spec.ts`, `owner.spec.ts`, `mobile.spec.ts`, and unit tests:

- Only F opens the dialog (double-click, double-tap, Enter/Space); single clicks/taps,
  slow taps, and M, I, L, "Studios" never do. The wordmark stays one continuous text run.
- One password field, no role words; a wrong password gets one generic message; the
  field is cleared after every attempt; nothing is stored in localStorage/sessionStorage.
- Owner password → `/owner`; moderator password → `/moderator`; a moderator opening
  `/owner` is sent to `/moderator`; `next=/owner` is ignored for moderators.
- Cookie `milf_private_session`: HttpOnly, SameSite=Strict, Path=/api.
- Signed out: 401 with `no-store` on every private route. Moderator: 200 on shared
  routes, 403 on every owner read and write, and no `sampleMessage`/`titleId` fields in
  the queue. CSRF token and `Origin` enforced; cross-origin sign-in 403; rate limit 429
  with `Retry-After`.
- Sign-out, then Back and reload, show "This session has ended". Revoking moderators in
  the Owner Panel locks an open moderator tab at its next request.
- CLI: identical owner/moderator passwords refused; `--password` refused; rotation ends
  only that role's sessions; activity shows `credential.rotated` by the server console.
- README steps 1, 2, 4 and 6 were also run by hand on a scratch database: the hidden
  prompt never echoes the password; the step 6 script printed `moderator`, `200`, `403`,
  `403`, `401`; the password never appeared in the server log.

| Capability | Signed out | Moderator | Owner |
|---|---|---|---|
| Live counts, errors in the last hour | 401 | Yes | Yes |
| Incident queue: acknowledge, resolve, note | 401 | Yes (reduced fields) | Yes |
| Analytics, health, catalog CRUD, activity, sessions | 401 | 403 | Yes |
| Passwords and settings | Server console only | No | Server console only |

## Playback (tested)

Advancing time (MP4 and HLS through hls.js), seek, pause/resume, captions on/off with the
cue text checked, full screen, resume from Continue Watching and after a reload, removing
a Continue Watching card, previous/next episode (with `currentSrc` changing), Up Next,
"Resume S1:E1" / "Next Episode S1:E2" labels, owner remote sources with a long encoded URL
under the CSP (no violations), and automatic fallback to the next source on a 503.

## Measurements

### Home bundle (production build)

| | Before | After |
|---|---|---|
| Entry JavaScript (`index-*.js`) | 342.92 kB (107.95 kB gzip) | 344.09 kB (107.50 kB gzip) |
| Entry CSS | ≈ 4 kB transferred | 32.5 kB (7.3 kB gzip) |
| Loaded on the home page | entry only | entry only: the watch, title, browse, Private Access, Owner and Moderator code are separate chunks |
| Owner Panel code on the home page | — | none (`OwnerApp`, `CatalogManager`, `panels.css` load only after sign-in) |

### Mobile loading (same conditions before and after)

iPhone 13 profile on Chromium, 4× CPU slowdown, 1.6 Mbps down / 150 ms RTT, cache
disabled, median of 3 runs, gzip on in both. Source: `docs/screenshots/{before,after}/metrics.json`.

| | Before | After |
|---|---|---|
| First Contentful Paint | 1076 ms | 1140 ms |
| Largest Contentful Paint | 1704 ms | 1864 ms |
| Cumulative Layout Shift | 0 | 0 |
| Load event | 979 ms | 1041 ms |
| Transferred JS / CSS / images | 104 / 4 / 90 kB | 105 / 7 / 145 kB |
| Horizontal overflow at 390 and 1440 px | 0 / 0 | 0 / 0 |

The new design costs about 60 ms FCP and 160 ms LCP on this throttled profile, mostly
the extra 55 kB of images (the full-width hero backdrop and the landscape Continue
Watching artwork). Images have reserved dimensions (CLS stays 0), and everything below
the hero is lazy-loaded.

### Load test (`LEVEL_SECONDS=20 WARMUP_SECONDS=5 npm run load-test`)

Isolated instance on the same 4-vCPU workspace as the load generator (so absolute numbers
are conservative). Raw output: `test-results/load-test-latest.json`.

**Scenario A: API** (home, search, title, filters, playback events, owner analytics; no think time)

| Users | req/s | p50 ms | p95 ms | p99 ms | Errors |
|---|---|---|---|---|---|
| 10 | 4388 | 1.8 | 5.8 | 8.8 | 0% |
| 25 | 4075 | 5.4 | 12.3 | 16.4 | 0% |
| 50 | 3308 | 14.4 | 25.8 | 34.1 | 0% |
| 100 | 2740 | 35.4 | 56.7 | 68.4 | 0% |

**Scenario B: HLS delivery** (playlists and segments paced like real playback)

| Users | req/s | p50 ms | p95 ms | p99 ms | Errors | Segments | Slow segments | MB/s |
|---|---|---|---|---|---|---|---|---|
| 10 | 3.8 | 1.2 | 3.1 | 102 | 0% | 87 | 0% | 0.64 |
| 25 | 9.6 | 1.3 | 2.8 | 6.1 | 0% | 220 | 0% | 1.62 |
| 50 | 20 | 1.1 | 2.5 | 5.3 | 0% | 443 | 0% | 3.06 |
| 100 | 37.5 | 1.1 | 4.0 | 10.5 | 0% | 876 | 0% | 6.08 |

In production, nginx serves `/media/`, so Scenario B measures the API's own media server
(used by Render's single service).

## Dependencies

- npm: `npm audit` reports 0 vulnerabilities. Shipped runtime packages: React 19.3.1,
  react-router 8.5.3, hls.js 1.7.4 (light build, loaded only when native HLS is missing).
- `@playwright/test` stays at 1.63.0: newer releases need a different browser build than
  the one installed in the workspace. It is a test-only dependency.
- C++: cpp-httplib 0.68.0, nlohmann/json 3.12.0, Argon2 20190702 (checksums verified);
  SQLite from the system (3.45.1 on Ubuntu 24.04).

## Screenshots

`docs/screenshots/before/` and `docs/screenshots/after/`: `home`, `title`, `player` at 390
and 1440 px (plus full-page versions), and the `owner-dashboard` / `moderator-dashboard`
at both widths (after only; the old build had one admin dashboard). Captured with
`CAPTURE_LABEL=after SKIP_BUILD=1 npm run test:e2e -- --config playwright.capture.config.ts`.
