# MILF Studios: test report

Date: 2026-12-05. Branch: `claude/milf-studios-cloud-setup-ld698x`. Everything below ran in
the Claude Code cloud workspace (Linux, Chromium 1.63 build) against **isolated test
instances**: a temporary database and media folder under `var/test/`, and random owner and
moderator passwords that exist only in the test process's memory.

## Search, studio credits, signature and UI cleanup (2026-12-05)

**Environment:** Claude Code cloud workspace. Production build (`npm run build`, API serving
`dist/` with `WEB_ROOT`) on the development database, Playwright **Chromium** headless.
The automated suite ran on its isolated test instance (`npm test`: 48 C++ tests and 116
Playwright tests passed, 2 skipped as before). **Mobile WebKit could not run**: the WebKit
browser is not installed in this workspace and browser downloads are not allowed here, so
"mobile" below means Chromium with iPhone 13 / iPhone SE emulation (size, touch, user
agent), not Safari and not a physical iPhone.

### Search geometry (measured before and after opening, CSS px)
| Width | Magnifier before → after | Field right edge | Field left edge: closed → open | Results panel right edge | Horizontal scroll |
|---|---|---|---|---|---|
| 1440 | 1369–1413 → 1369–1413 | 1413 | 1369 → 973 | 1413 | none |
| 390 | 331–375 → 331–375 | 375 | 331 → 15 | 375 | none |
| 320 | 261–305 → 261–305 | 305 | 261 → 15 | 305 | none |

Sampled every 50 ms during the reveal: the icon and the right edge never moved while the
clip's left inset shrank. Hover (mouse) opens without focus and closes on leave; click and
tap open and focus the input in one gesture; pointer travel icon → field → results keeps it
open; typing and arrow keys keep it open; Escape returns focus to the icon; an outside tap
closes it; the header stays visible. Slow responses: a 1.5 s stale response never replaces
a newer query, and a 3.2 s response shows "Still searching…" first.

**Bug found by the new rapid-toggle test and fixed:** after Escape (focus back on the icon)
a hover-opened field never closed, because focus on the icon counted as "engaged". Only
focus inside the field or results counts now.

### Studio credits
- Footer: wordmark, *Press play. Feel the frame.* beneath it, *Developed by Lucas*, the
  copyright on its own line, *Special credits to MILF Community* last. The old tagline is
  gone from the page and from both meta descriptions in `web/index.html`.
- Intro: credits appear lower left during the 5.80–8.40 s hold (first line from 5.9 s,
  second from 6.65 s), fade with the scene from 8.4 s; the page unlocks at 10 s as before.
  Seeking the real animations: 5.6 s both 0, 6.5 s first > 0.6 and second 0, 8.0 s both 1,
  9.5 s < 0.1. They never overlap Skip at 390 or 1440 px. Reduced motion: no animation.
- Signature (fake clock, `Math.random` pinned): 75 s wait, typing, 120 s hold (within one
  500 ms tick), 400 ms fade, next wait 6.5 min; paused by a hidden tab (20 min passed, clock
  unchanged, no burst on return), search, the Private Access dialog, `/watch` and private
  panels; one element after repeated client navigation, with time carried across routes;
  hidden at once when playback starts; steps aside for the footer credits; at 320 px it fits
  and sits above the title page action dock; taps pass through it.

### UI cleanup
- Title page "0 seasons, 0 episodes": the counts come from published episode rows; a series
  drafted from TMDB (Breaking Bad) has none. The page now says *Episodes not listed yet*
  for a missing episode list and *No episodes are playable yet.* (or "N of M can be played
  now") when episodes exist without media; the API adds `playableEpisodeCount`; poster
  cards no longer say "0 seasons".
- *Read More* appears only when the four-line clamp actually hides text (measured with
  `scrollHeight`, re-measured on resize and after web fonts load). Before, it appeared for
  any synopsis over 220 characters, including at 1440 px where nothing was cut.
- Browse: the *Type* label sat inside the pill and 6 px off the other labels; it is now
  above the control and aligned. The search placeholder was cut off at 390 px and said
  "movies, shows"; it now reads *Search films and series*.
- Search results panel is opaque (page text showed through it).
- `npm run screenshot` captured the first-visit intro over every page and blank lazy
  posters below the fold; it now uses returning-visitor state and scrolls before capture.
- Checked and working, no changes needed: `npm run typecheck`, `build`, `build:api`,
  `build:web`, `preview`, `migrate`, `access:status`, `test`. No console errors or
  warnings, no horizontal overflow and no element outside the viewport on 9 public pages
  at 320, 390 and 1440 px.

## Big Buck Bunny: first verified, publicly playable film (2026-12-05)

**Environment:** Claude Code cloud workspace (Linux). The development database
(`var/data/milf-studios.sqlite3`, migrated to schema 8; backup taken first) and media
folder `var/media/`, served by the **production build** (`milf-studios-api serve` with
`WEB_ROOT=dist`, port 18557, same server code that runs on Render). Browser: Playwright
**Chromium** headless. **Not** a live site: Render has not been deployed from this commit.

**This is real playback of the real film**, not a fixture or demo clip. (The unit test and
the Playwright suite still use generated fixtures and the demo catalog; those are listed
separately below.)

### Source and license
| | |
|---|---|
| Download page | https://peach.blender.org/download/ |
| File | https://download.blender.org/demo/movies/BBB/bbb_sunflower_1080p_30fps_normal.mp4.zip (275,524,128 bytes, SHA-256 `e320fef3…7e62b362`) |
| Film inside | `bbb_sunflower_1080p_30fps_normal.mp4`, 276,134,947 bytes, SHA-256 `ae510058…7f97658` |
| Source streams | H.264 High 1920 × 1080, 30 fps; MP3 stereo + AC-3 5.1; 634.6 s |
| License | Creative Commons Attribution 3.0 (verified on https://peach.blender.org/about/) |
| Attribution | (c) copyright 2008, Blender Foundation / www.bigbuckbunny.org |
| Poster | official press kit `poster_big.jpg` (sponsor logos cropped off) |
| Backdrop | frame from the film at 2:04 |

### Import
| Check | Result |
|---|---|
| Output | `video.mp4`, **251,424,967 bytes (251.4 MB)**: H.264 copied unchanged, AAC stereo 48 kHz, 634.6 s (10:35), faststart |
| Disk used | about 252 MB (video + 8 image sizes); about 900 MB free needed during the import |
| First import | 18 s after download |
| Second run | "Already imported and verified", 0.2 s, nothing downloaded |
| `--force` run | still 1 title row, 1 `mp4` source, 1 video file |
| Killed during the video write | previous `video.mp4` unchanged (same SHA-256); next run cleans the temp file |
| Catalog | published, runtime 635 s, G; first in Recently Added and Movies; search "Big Buck Bunny" → 1 result |
| Byte ranges | HEAD: `Accept-Ranges: bytes`; ranged GET → 206 with correct `Content-Range` |

### Viewing journey (real playback)
| Step | Desktop 1440 × 900 | iPhone 13 **emulation** (Chromium) |
|---|---|---|
| Header search "Big Buck Bunny" | 1 result | 1 result |
| Title page `/title/big-buck-bunny` | "Film · 2008 · 11 min · G", poster and hero loaded, credits with CC BY 3.0 link, footer last line unchanged | same |
| Watch Now | `/watch/big-buck-bunny`; 1920 × 1080, duration 634.6 s, time advances | same |
| Audio | decoded bytes > 0, not muted | same |
| Seek to the middle (317 s) | plays on | plays on |
| Reload | resumes at 325.5 s ("Resumed at 5:25") | resumes at 325.5 s |
| Seek near the end (622 s) | reaches 634.2 s of 634.6 s | reaches 634.2 s of 634.6 s |
| Controls | 44 × 44 px play, fullscreen, back | 44 × 44 px; seek bar 350 × 28 px |
| Video requests | 8, all 206 (range) | 8, all 206 (range) |

**WebKit was not run**: its browser is not installed in this workspace, and no physical
iPhone was used. The mobile row is Chromium with iPhone 13 emulation (viewport, touch, user
agent). Check Safari on a real iPhone after the Render deploy (README, "Check it on your
iPhone").

### Automated tests (fixtures, not the real film)
- `reimport_keeps_owner_edits_and_stores_credits` (C++): a generated 2 s H.264 + MP3 clip;
  checks AAC conversion, H.264 copy, owner edits kept, credits stored and returned, one
  record and one file. A mutation (owner edits not preserved) makes it fail.
- `tests/e2e/browse.spec.ts`: the button label is now **Watch Now**.

## TMDB artwork and broken-poster diagnosis (2026-12-05)

**Environment:** Claude Code cloud workspace, development database only
(`var/data/milf-studios.sqlite3`, migrated to schema 7; backup `*.pre-v7-*.bak`). No live
site exists yet, so every page check below was made **locally** against the production
build (`npm run build`, served by the API with `WEB_ROOT=dist`).

**Token:** the backend reads `TMDB_READ_ACCESS_TOKEN`. Here the token is a network secret
for `api.themoviedb.org` injected by the environment's proxy; `.env` holds only the
placeholder `proxy-injected`. `milf-studios-api artwork-check` → `TMDB: authenticated (HTTP 200)`.
The token never appears in the repository, logs, API responses or `dist/`.

**Screenshot diagnosis.** Our Shows route `/browse?type=series` has the page title
"Series | MILF Studios" and the MILF Studios wordmark; no "CineJoy" text appears. Every poster answered
HTTP 200 `image/jpeg` with `naturalWidth` > 0 at 390 px and 1440 px, after scrolling, and after reload.
The described screenshot (header "Cinejoy", broken-image icons with alt text, Season
badges) is CineJoy's own `/series` page. Our collector opens that page with image downloads blocked,
which renders exactly that (reproduced). It is not our frontend. The Simpsons and Breaking Bad were
review candidates (#94, #106), not catalog titles, so they could not appear on our Shows page.

**Repair, real data (TMDB).** Breaking Bad (candidate #106, `tmdb:series:1396`, listing page
https://cinejoy.pk/series/1396-breaking-bad-2008) was drafted with `sync-draft 106`. TMDB
#1396 "Breaking Bad" (2008) matches the title and year. Poster 2000×3000 and backdrop
3000×1688 were imported, along with the synopsis. A second run downloaded nothing (2 unchanged).
The draft stays private because it has no authorized playback source; "Watch Now" shows
"Not Available Yet". On a throwaway copy of the database (`var/tmp/verify-shows.sqlite3`) where the draft was
marked visible, the Shows page showed the poster: HTTP 200 `image/jpeg`, naturalWidth > 0
at 390 and 1440 px, and after reload. The title page showed the backdrop as the hero and the
poster in its portrait slot.

**Owner artwork kept, manual review.** The 5 demo titles (The Glass Harbor, Midnight
Orchard, Paper Lanterns, Northbound Signal, Quiet Hours) keep their owner artwork (10
placements). They have no stable ID. TMDB has no record for 4 of them; for Paper Lanterns
it lists a different 2016 film (#517573), which is not applied.

**Fixture tests** (`server/tests/test_main.cpp`, local fake TMDB server): a remake with the
same name gets its own artwork; a multi-season series gets stills per season, and a missing
still or backdrop becomes a placeholder; a broken image is recorded as failed; a portrait
image is never used as a backdrop; a mismatched record goes to review; locked and owner
artwork are kept, even with `--force` for locked art; identical bytes are stored once; a
second run downloads nothing; a rejected token stops the run without changes; corrected
matches; owner removal stays removed.

## Library catch-up and daily catalog check (2026-12-05)

**Database updated: development only** (`var/data/milf-studios.sqlite3` in the cloud
workspace). No preview or production database was touched. No live website exists yet:
nothing below was verified on a public site.

**Source:** CineJoy, https://cinejoy.pk/, public listing pages (its `robots.txt` allows all
paths; it has no feed, sitemap or API). Read with `scripts/cinejoy-collect.mjs` in headless
Chromium, metadata only. CineJoy's access key, stream links, player pages and images were
not read.

| Run | Started (UTC) | Finished (UTC) | Trigger | Result |
|---|---|---|---|---|
| #1 catch-up | 2026-12-05 16:37:20 (17:37 Europe/Zagreb) | 16:45:48 | `sync-now` (same code as the 04:00 schedule) | baseline: 399 items, all new to the catalog |
| #2 same import again | 2026-12-05 16:45:53 | 16:54:22 | `sync-now` | 382 already known, **0 duplicates created**; 10 series and 7 episodes were new because the live listings changed between the runs |

Verified coverage of run #1 (endless listings, about 20 titles per load):
- `/movies` (Popular): 4 loads, 93 titles.
- `/series` Popular (with *New Seasons Airing*): 4 loads, 65 titles.
- `/series` On Air: 2 loads, 44 titles.
- `/series` Airing Today: 2 loads, 51 titles.
- Episodes: 25 on-air series opened, latest season with aired episodes. 184 aired episodes were kept from 23 series. Skipped: 3,149 upcoming or unscheduled episodes, and 1,838 older aired episodes beyond the 10 most recent per series.

**Pagination and episodes:** listings are endless scroll and have no page numbers, so a run
reads a bounded window. Series pages expose seasons and episodes. Upcoming episodes show
their air date instead of a running time; unscheduled placeholders show neither. Both are
skipped. Not covered: titles beyond each window, earlier seasons, and episodes of series
that are not on air.

An earlier attempt kept every aired episode of the latest season. It produced 2,029
episodes, mostly from daily shows: Doraemon 655, Running Man 589, Coronation Street 224.
That run was discarded by restoring the backup taken just before it. The collector now
keeps the 10 most recent aired episodes per series.

| Development database | Before | After |
|---|---|---|
| Catalog movies / series / seasons / episodes | 3 / 2 / 2 / 4 | 3 / 2 / 2 / 4 (unchanged) |
| Discovery candidates (movies / series / episodes) | 0 / 0 / 0 | 93 / 132 / 191 |
| Published / queued for review / skipped | — | **0 published**; **416 queued** (status *New*); 0 needs review; 0 duplicates |

Why nothing was published: none of the discovered titles has an approved playback source,
confirmed streaming permission or a playback check. Discovery only proposes candidates.
None of the five demo titles is listed on CineJoy, so none matched the catalog.

Real examples (all *New*, awaiting review):
1. Movie `tmdb:movie:1170608`: *Dune: Part Three* (2026).
2. Movie `tmdb:movie:1003596`: *Avengers: Doomsday* (2026).
3. Series `tmdb:series:153312`: *Tulsa King* (2022).
4. New episode `tmdb:series:456:s38e9`: *The Simpsons* S38:E9, "Jersey Score". The next episode, S38:E10 on Dec 6, was correctly skipped as upcoming.
5. New episode `tmdb:series:153312:s4e8`: *Tulsa King* S4:E8, "Storm Front". S4:E9 on December 11 was skipped.

| Check | Result |
|---|---|
| C++ unit tests | **44 passed** |
| New unit scenarios | First run queues a title missing from the catalog instead of hiding it in the baseline. New movie, new series, new season (S2:E1 attaches to the existing series), new episode of an existing series. Duplicate and ambiguous titles go to review. Namespaced IDs keep one key across CSV, feed and collector (same listing twice: 0 new, 0 rows added). Known candidates follow the catalog (added by hand → *Already in catalog*; deleted → back to review). An interrupted paginated import (page 2 fails) applies nothing and keeps the checkpoint. Collector: success with coverage; unavailable source (3 attempts, last success still shown, error counted); structure change (exit 4, no retry); a hung collector stopped at its timeout. Drafts keep `first_discovered_at` and stay unpublished. |
| Playwright (`npm test`, isolated database) | **98 passed**, 0 failed, 2 skipped by design |
| New `tests/e2e/sync.spec.ts` | Same CSV twice: second import creates nothing. Drafts stay private (404, not in search, not on the series page). Publishing is refused until source + permission + playback check. Then the episode appears in search, as the first *New Episodes* card (linking to `/watch/northbound-signal?episode=…`) and on its series page, and plays from there. Unchanged home page answers 304 (ETag). Owner Panel → Catalog Sync shows the counts. |
| Docker image (`milf-studios:verify`, collector included, 1.57 GB) | 21 container checks + 37 Playwright tests passed. Headless Chromium 158 starts inside the image as the `milf` user. `sync-now` with the collector ran inside the container: CineJoy was not reachable from the container in this sandbox (its HTTPS interception gives `ERR_CERT_AUTHORITY_INVALID`), and the run retried 3 times and reported `source_unavailable`, as designed. |

**Daily schedule status: configured, awaiting deployment.**
- `render.yaml` sets `DISCOVERY_COLLECTOR_COMMAND`. The defaults are 04:00 Europe/Zagreb, and the image contains the collector.
- Next scheduled run once deployed: **2026-12-06 04:00 Europe/Zagreb (03:00 UTC)**, then daily. Production does not exist yet.
- In this workspace no server runs continuously, so nothing runs there at 04:00. The local `.env` now sets the collector, so `npm run dev` would run it.
- Remaining gaps:
  - Each run covers a bounded window. Titles that leave CineJoy's popular and on-air lists before a run are not seen.
  - Render's own build has not run. Here, the browser download host was blocked, so the verification build supplied the same Chromium build from the workspace. If the download fails on Render, the image still builds and each check reports "No browser could be started".

## Cinematic redesign: floating header, header search, scroll reveal (2026-12-05)

Before/after homepage at 320, 390, 768 and 1440 px: `docs/redesign/before/`,
`docs/redesign/after/`. Recording (iPhone 13 profile, Chromium emulation):
`docs/redesign/recording/redesign-iphone.mp4`, with stills of each state in the same folder
(shelf arriving soft → sharp, header hidden → back on scroll up, search opening to the left,
live results for a real title).

| Check | Result |
|---|---|
| C++ unit tests | **39 passed** (new: backdrop focal point parsing) |
| Playwright (`npm test`, isolated database) | **97 passed**, 0 failed, 2 skipped by design (desktop Chromium + iPhone 13 profile on Chromium) |
| New header/search/reveal tests (`header.spec.ts`, `header-mobile.spec.ts`) | **20 passed**: header hide/show with thresholds and rapid direction changes, focus keeps it visible, no content shift; search opens leftward with the icon's right edge anchored and the logo still; live results, ArrowUp/Down + Enter, empty state, clear, Escape returns focus to the icon, outside tap closes; a stale slow response never replaces newer results; "Still searching…" after 2.5 s; hidden F works after search closes (mouse and double-tap); fits at 320 and 390 px (input, clear, close, no overlap); reveal: soft only below the band, sharp after crossing, once per visit, fast jump to the bottom leaves nothing soft, keyboard focus reveals at once, reduced motion never soft |
| No horizontal overflow | `/`, browse, search, two title pages and the player at 320, 390, 768, 1440 px: 0 px |
| Credits | "Developed by Lucas"; "Special credits to MILF Community" is the last footer line; old text appears nowhere; both at least 15 px, full contrast |
| Intro → home | At the 10 s deadline: hero image already decoded, header in place, scroll position and hero position unchanged (0 → 0), page un-inerted; intro tests all pass |
| Text contrast over the brightest artwork | Northbound Signal (mean luminance highest of the demo backdrops) forced into the hero; worst case against the brightest pixel behind each text box: title 12.8:1 (390) / 9.0:1 (1440), synopsis 15.0 / 12.5, meta line 14.6 / 11.0, kicker 7.7 / 6.4 (was 3.4 before a fix) |
| WebKit | **Not run**: WebKit is not installed in this workspace and installing browsers is not allowed here. Mobile results are Chromium with the iPhone 13 profile (emulation), not Safari or a physical iPhone |

### Scroll performance (emulation, not a physical device)

Same conditions before and after: Chromium, iPhone 13 profile, CPU throttled 4×, home page,
four fast synthetic flicks (down 1400, down 1400, up 1200, up 1600 px at 4000 px/s), traced.
Three runs each; per-run totals over the ~4.6 s gesture.

| | Frame time median / p95 / max | Frames over 33 ms | Main-thread paint | Raster | Style recalc |
|---|---|---|---|---|---|
| Before | 16.7 / 16.7 / 16.8 ms | 0, 0, 0 | 37–49 ms | 3–5 ms | 0 ms |
| After | 16.7 / 16.8 / 16.8–33.4 ms | 0, 0, 0 (one 33 ms frame in one run) | 100–119 ms | 16–17 ms | 44–64 ms |
| After, reveal blur disabled | 16.7 / 16.8 / 16.8–33.4 ms | 1, 0, 0 | 79–80 ms | 15–18 ms | 40–45 ms |
| After, header backdrop blur disabled | 16.7 / 16.8 / 16.8–33.4 ms | 1, 0, 0 | 108–124 ms | 17–20 ms | 48–59 ms |

Reading: the frame rate holds at 60 fps; the redesign costs roughly 0.4 ms of extra paint per
frame (the reveal's 2.5 px blur about a third of it, the header's backdrop blur little).
Isolated 33 ms frames appear with and without the blur, so the blur is not the cause of
stutter and was kept. Style recalculation comes from the reveal state changes and the
header toggling `data-hidden` (once per direction change, not per frame). A physical
iPhone was not available; Safari's compositor may behave differently.

## Final launch check (2026-12-05)

Tested commit: the commit that adds this section (parent `238d704`), branch
`claude/milf-studios-cloud-setup-ld698x`. Production image built from the committed
`Dockerfile` (in this workspace only, a scratch copy also trusts the workspace's HTTPS
proxy CA for `npm ci`), started with its own entrypoint (`milf-studios-api serve`).

| Check | Result |
|---|---|
| C++ unit tests | **38 passed** (local and inside the Docker build) |
| Playwright, local isolated instance (`npm test`) | **77 passed**, 0 failed, 2 skipped by design |
| Playwright against the production container | **75 passed**, 0 failed, 2 skipped by design; 2 tests excluded because they drive the host console against a local database (both pass locally) |
| Container: health, home, API, deep links, 404s, CSP, first-start demo import (`PORT=10000`, fresh disk) | **21/21 passed** (`scripts/verify-container.sh`) |
| Listens on `0.0.0.0:$PORT` | Pass: `/proc/net/tcp` shows `00000000:2711` (0.0.0.0:10001), log `listening on http://0.0.0.0:10001 (production)` |
| Restart persistence | Pass: owner password, catalog edit, deletion, analytics, movie and both episode HLS playlists (HTTP 200 before and after) |
| Viewer journeys | Pass: Watch Movie (the home button reads "Watch Movie"; testid `watch-now`), time advances, captions, seek, resume after refresh, episode switch with a different source, up-next, missing source → Try Again, stalled media, unavailable title; 1 movie and 2 distinct episodes played |
| Intro, footer credits, hidden F, owner/moderator panels, server-side denial, sign-out, revocation | Pass (desktop Chromium + iPhone 13 profile on Chromium) |
| WebKit (desktop and mobile Safari engine) | **Not run**: WebKit is not installed and browser downloads are not permitted here. Repeat with `npx playwright install webkit && MOBILE_BROWSER=webkit npm run test:e2e`. |
| Public HTTPS URL | **None**: no Render deployment of this commit is visible (no GitHub deployments or commit statuses), and opening a public tunnel from this workspace was refused by its safety controls. |

**Bug found and fixed:** under the load test, a transient `database is locked` (the catalog
check's write starved by thousands of writes per second) ended the daily scheduler thread
for good. The scheduler now logs a warning, waits 60 s, reopens the database and resumes;
the catch-up logic re-runs a slot that failed before it was recorded. Regression test:
`scheduler_survives_errors_and_stops_promptly`. Rerun under the same load: three retries
logged during saturation, scheduler still running, HTTP errors 0%.

**Load test, local isolated instance** (`npm run load-test`, 60 s per level, this workspace's
shared CPU, API and load generator on the same machine; not a production measurement):

| Scenario | 10 users | 25 users | 50 users | 100 users |
|---|---|---|---|---|
| A, API browsing mix: req/s, p95 | 2,666, 8.2 ms | 2,323, 21.4 ms | 2,438, 36.5 ms | 2,085, 77.9 ms |
| B, HLS viewers: segments/s, MB/s, p95 | 4.4, 0.73, 2.3 ms | 9.9, 1.63, 1.8 ms | 19.7, 3.12, 2.0 ms | 38.9, 6.24, 2.7 ms |

Errors 0% at every level; API memory 55 to 123 MB. Production capacity on Render Starter
(0.5 CPU, 512 MB) will be lower and is unmeasured: its network, disk and CPU limits apply,
and video bandwidth (about 6 MB/s for 100 simultaneous viewers of the demo bitrate) is the
first limit to watch.

## Summary (latest run: first-visit intro, footer credits, Render plug-and-play)

| Check | Result |
|---|---|
| C++ unit tests (`npm run test:unit`) | **37 passed**, 0 failed (includes the daily catalog check lifecycle) |
| Playwright functional tests (`npm test`, isolated database) | **77 passed**, 0 failed, 2 skipped by design (desktop Chromium + iPhone 13 profile on Chromium) |
| Intro tests (`tests/e2e/intro.spec.ts`) | **20 passed** across both projects, 2 skipped by design (Escape and /watch autoplay run in the desktop project only) |
| Production build (`npm run build`) | Passes (`tsc` strict, Vite, gzip assets) |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Vendored C++ libraries | `sha256sum -c third_party/SHA256SUMS`: all OK |
| Docker image (production `Dockerfile`) | Builds (801 MB, mostly FFmpeg); the build runs the 37 unit tests and renders the demo media |
| Container on `PORT=10000`, fresh data folder, restart (`scripts/verify-container.sh`) | **21 checks passed**, 0 failed; **53 Playwright tests passed against the container** (intro, browse, mobile, playback) |

Which checks used emulation: every "mobile" result above ran on **Chromium with the iPhone 13
profile** (390 × 844 viewport, touch, mobile user agent). No WebKit engine was available.

## Blocked or awaiting verification

| Item | Status | Exact limitation, and how to repeat it |
|---|---|---|
| Mobile WebKit (Safari engine) | **Could not run** | WebKit is not installed in the workspace and browser downloads are not permitted there. On a Mac or Linux machine: `npx playwright install webkit`, then `MOBILE_BROWSER=webkit npm run test:e2e`. |
| Physical iPhone | **Awaiting owner test** | Needs a real device: open the onrender.com URL in Safari and follow README, "Deploy from GitHub to Render → Check it on your iPhone". |
| Render itself | **Awaiting owner deployment** | Not deployed (nothing was purchased or published). The same image was run locally the way Render runs it (below). Render's build machines, disk mount, Shell and HTTPS proxy are verified only after **Deploy Blueprint**. |
| Docker build inside this workspace | Worked around | The workspace intercepts HTTPS with its own CA, so `npm ci` inside Docker failed with `SELF_SIGNED_CERT_IN_CHAIN`. The verification build used a scratch copy of the Dockerfile that trusts that CA in the web stage only (`--build-context sandboxca=/root/.ccr`); the committed Dockerfile is unchanged and is what Render builds. Repeat anywhere with normal HTTPS: `./scripts/verify-container.sh`. |
| nginx configuration | Not run against nginx | Reviewed, not executed (`nginx -t` on the server). |
| Remote CDN sources | Emulated | Tested with a fictional origin (`https://media.e2e.test`) served by request interception. |

## First-visit intro (tested)

| Requirement | How it was checked | Result |
|---|---|---|
| Full silent sequence once, unlocks at the 10-second deadline (home) | fresh profile; overlay visible at `domcontentloaded`, no `audio`/`video` in the scene, removed after 9 to 13 s with reason `deadline` | Pass (desktop, emulated iPhone, container) |
| Direct title entry | `/title/the-glass-harbor` on a fresh profile; title page loads underneath | Pass |
| Background frozen during playback | wheel, PageDown, Space: `scrollY` stays 0; four Tab presses never focus anything inside the page (`#root` is `inert`) | Pass |
| Autoplay held | direct `/watch` visit: video stays paused at 0 s for 3 s, then plays and advances after the intro | Pass (desktop) |
| Decorative F inert | double-click / double-tap on the F position during the intro: no Private Access dialog | Pass |
| Skip, Escape | button (keyboard and touch) and Escape release within 1 s | Pass |
| Reduced motion | `reducedMotion: 'reduce'`: static wordmark, zero letter animations, released in under 5 s | Pass |
| Blocked localStorage | `localStorage` getter throws: no overlay, no intro chunk request, page usable | Pass |
| Background tab after the deadline | deadline timer held back (as a throttled background tab), `visibilitychange` after 10.3 s unlocks at once | Pass |
| Refresh halfway, new tab, browser restart (persistent profile) | no overlay inserted at any time (MutationObserver from the first script), no `scene-*.js/css` request | Pass |
| Private routes | `/owner`, `/moderator`, `/admin`: no overlay, flag not consumed | Pass |
| After unlock | scrolling, Tab focus, navigation, video playback; real header F by double-click, Enter and double-tap opens Private Access | Pass |
| No layout shift or scroll jump on release | hero bounding box identical before and after; `scrollY` unchanged | Pass |
| Footer credits | both exact lines visible at 390 and 1440, no horizontal overflow | Pass |

Visual review: frames seeked on the real CSS animations (`docs/intro/*.png`) and real-time
recordings (`docs/intro/intro-1440-home.webm`, `intro-390-home.webm`, Chromium, 25 fps).
Refined after review: the first throw originally filled the phone screen with an unreadable
blur (Chromium blurs before the perspective projection), so the starting depth and blur
were reduced; letters were flattened by a blend-mode group, so each letter now has its own
perspective aimed at one shared vanishing point; the glass reflection was a hard bar and is
now a soft, masked streak. Intro chunk: 1.9 KB JS + 2.0 KB CSS gzip, only on a first visit;
the gate adds about 1.3 KB gzip to the main bundle.

## Deployment checks (Docker image used by `render.yaml`)

`./scripts/verify-container.sh` ran the image with `PORT=10000` (not the default 8080), a
fresh host folder mounted at `/var/data`, and `RENDER_EXTERNAL_URL` as Render sets it:

- First start: `First start: creating the database and importing the demo catalog (one time).`;
  `/api/health` → `{"schemaVersion":4,"status":"ok"}` after 6 s (it answers only after migrations).
- Deep links refreshed: `/title/the-glass-harbor` and `/watch/northbound-signal?episode=…` → 200
  with the app shell; hashed assets → 200; `/assets/does-not-exist.js`, `/api/does-not-exist`,
  `/api/catalog/titles/does-not-exist`, `/media/does-not-exist/video.mp4` → **404** (never the
  app shell); CSP header present; 7 playable demo IDs in the catalog.
- `set-owner-password --password-stdin` and `set-moderator-password --password-stdin` through
  `docker exec` (random values read from a private temp file, never printed or passed as arguments).
- Browser, first run: owner signs in through the F, edits a title, deletes a demo title, plays a film.
- Restart with the same folder: no second demo import; owner password, title edit, deletion
  and the analytics playback start all survived.

## Earlier runs

Earlier runs on this branch (Private Access, panels, catalog check) are summarized below.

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
