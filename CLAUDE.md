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
- Exact footer credit: `Developed by Lucas Advanced Technologies`
- Colors: midnight `#080E16` background, ice-blue `#8EDFFF` accents, cool-white `#EFF8FF` text.
  Restrained glow only on primary actions and focus states. Transitions 150–220 ms,
  opacity/transform only, and respect `prefers-reduced-motion`.

## Hidden admin entrance (do not break)
Only the **F** in the header wordmark opens `/admin`: double-click (mouse), double-tap
(touch), or Enter/Space when focused. A single click/tap does nothing; M, I, L, and
"Studios" never open admin. Keep the wordmark visually continuous (same font run, no
horizontal padding), keep `touch-action: manipulation` on the F only, and never add admin
links to public navigation. Implementation: `web/src/components/Wordmark.tsx`; tests:
`tests/e2e/admin.spec.ts` and `tests/e2e/mobile.spec.ts`.

## Layout
- `server/` C++20 API (CMake). cpp-httplib, nlohmann/json, Argon2 are vendored and pinned in
  `third_party/` (see `third_party/VERSIONS.md`); SQLite is the system library.
  Every SQL value goes through prepared-statement `bind()`. Schema changes are new entries
  in `server/src/migrations.cpp` (never edit an applied migration).
- `web/` React + TypeScript + Vite frontend (Vite root is `web/`, output `dist/`).
- `demo/` demo catalog text; `scripts/generate-demo-media.sh` renders the media.
- `scripts/` bootstrap, dev stack, e2e runner, load test.
- `deploy/` nginx site and systemd unit for production.
- `var/` (gitignored) local database, media, demo build, test runs.

## Commands (run from the repository root)
- `./scripts/bootstrap.sh`: idempotent setup (safe to rerun; preserves data).
- `npm run dev`: start API (8080) + Vite (5173); `npm run stop` to stop.
- `npm run build`: build API and production frontend.
- `npm test`: C++ unit tests + Playwright functional tests (isolated database).
- `npm run load-test`: load test against an isolated instance.
- `npm run admin:create`: create an administrator (hidden password input).

## Rules
- Never commit `.env`, real passwords, or media in `imports/`.
- Tests always use an isolated database (`scripts/run-e2e.mjs`, `scripts/load-test.mjs`).
- Keep README.md, `.env.example`, `.env.production.example`, and the code consistent.
