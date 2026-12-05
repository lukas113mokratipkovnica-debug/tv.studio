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
- Exact footer credits, two lines: `Developed by Lucas Advanced Technologies` and
  `Special credits to MILF COMMUNITY`
- Colors: midnight `#080E16` background, ice-blue `#8EDFFF` accents, cool-white `#EFF8FF` text.
  Restrained glow only on primary actions and focus states. Transitions 150–220 ms,
  opacity/transform only, and respect `prefers-reduced-motion`.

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
`tests/e2e/owner.spec.ts`, and `tests/e2e/mobile.spec.ts`.

## First-visit intro (do not break)
`web/src/lib/intro.ts` (main bundle) decides before React renders: public pages only, once
per browser profile via the stable localStorage key `milfStudios.introSeen` (written when it
starts; storage errors mean no intro). It owns the lock (`inert` on `#root`, scroll/keys
blocked, media paused), the 10 s deadline (2.6 s reduced motion), Skip/Escape and cleanup.
The scene (`web/src/intro/`) is a lazy chunk requested only when the intro plays. Tests set
the flag through `storageState` in `playwright.config.ts`; `tests/e2e/intro.spec.ts` opts out.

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
- Keep README.md, `.env.example`, `.env.production.example`, and the code consistent.
