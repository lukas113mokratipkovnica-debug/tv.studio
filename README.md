# MILF Studios

A free streaming website for movies and TV shows. Visitors watch without an account;
progress is saved on their own device. One hidden entrance (the **F** in the logo) opens
**Private Access**: the password you enter decides whether you reach the **Owner Panel**
(analytics, health, catalog management, sessions) or the **Moderator Panel** (live counts
and the playback-problem queue). Private access is **disabled until you set a password**
(see [Private Access Setup](#private-access-setup)).

- Future production address: **https://tv.milf-studios.com**
- Footer credits: **Developed by Lucas**, and **Special credits to MILF Community** as the last line of the footer
- Language: English (en-US)

| Part | Technology |
|---|---|
| Website | React 19, TypeScript, Vite 8 (folder `web/`) |
| API and media server | C++20, CMake, cpp-httplib, SQLite, Argon2id (folder `server/`); also serves the built website in production (`WEB_ROOT`) |
| Video | HLS (native, or hls.js loaded on demand) and MP4, WebVTT captions |
| Tests | C++ unit tests, Playwright functional tests, a Node.js load-test tool |
| Hosting | Render (`render.yaml` + `Dockerfile`, one service with a persistent disk) or one Ubuntu server (nginx + systemd) |

**Ports:** the website runs on **5173** and the API on **8080**. In development the
website forwards `/api` and `/media` requests to the API, so your browser only ever
talks to `http://127.0.0.1:5173`.

**The one command that starts everything** (after the setup below): `npm run dev`

---

## 1. Start development in Claude Code

Claude Code on the web runs this project in a cloud workspace: a temporary Linux
computer that already has Git, Node.js 22, a C++ compiler, CMake, and FFmpeg. You do not
type into a terminal there. Instead, you type requests into the Claude Code chat and
Claude runs the commands. Every command below runs from the **repository folder**, which
is `/home/user/tv.studio` in the workspace.

> **Workspace-only addresses.** `http://127.0.0.1:5173` (website) and
> `http://127.0.0.1:8080` (API) exist **only inside the cloud workspace**. Your own
> browser cannot open them. This workspace offers **no public preview link**, so to see
> the site, ask Claude to take screenshots (step 6). To use the site in your own browser,
> follow section 2 on your own computer.

1. **Open the repository.** Go to https://claude.ai/code, choose the repository
   `tv.studio`, the branch `claude/milf-studios-cloud-setup-ld698x` (or `main` after you
   merge it), and the environment **tv.studio**. Start a session.

2. **Run the bootstrap.** Type into the chat:

   ```text
   Run ./scripts/bootstrap.sh from the repository folder and show me the last 20 lines.
   ```

   Claude runs `./scripts/bootstrap.sh`. Expected result: the last lines say
   `==> Bootstrap complete`, followed by `Start the site: npm run dev`. The first run
   takes about 3 to 5 minutes (it installs packages, builds the API, and renders the demo
   videos). Later runs take a few seconds. Running it again never deletes your settings,
   administrators, database, or media.

   (When the **tv.studio** environment's setup script finds `scripts/bootstrap.sh` on
   the checked-out branch, it runs the bootstrap automatically as each new session starts.)

3. **Start the site.** Type:

   ```text
   Start the site in the background with npm run dev and confirm both servers respond.
   ```

   Claude runs `npm run dev`. Expected result: the log shows
   `MILF Studios API listening on http://127.0.0.1:8080` and
   `MILF Studios is starting at http://127.0.0.1:5173`, and
   `curl -s http://127.0.0.1:5173/api/health` prints `{"schemaVersion":8,"status":"ok"}`.

4. **Play the first movie.** Type:

   ```text
   Open http://127.0.0.1:5173 in the workspace browser, click Watch Now, and confirm the video time advances.
   ```

   Expected result: Claude reports that "The Glass Harbor" is playing and the video time
   advances (for example, from 1 second to 4 seconds).

5. **Turn on Private Access in the workspace (optional).** The chat has no hidden
   prompt, so never type a real password into it. Instead, type:

   ```text
   Create a random workspace-only owner password in var/run/workspace-owner-password (mode 600) and set it with set-owner-password --password-stdin, reading from that file.
   ```

   Expected result: `The owner password is set. Every existing owner session has been
   signed out.` The file is inside `var/` (ignored by Git) and exists only in this
   temporary workspace. Use a different password on your own computer and in production,
   set with the hidden prompt (see [Private Access Setup](#private-access-setup)).

6. **See the pages.** Type:

   ```text
   Run npm run screenshot and show me the screenshots.
   ```

   Expected result: images of the home page, browse, a title page, the player, the
   Private Access page, and the phone layout, saved in `test-results/screenshots/`.

7. **Run the tests (optional).** Type `Run npm test`. Expected result: the C++ tests
   report `0 failure(s)` and Playwright reports all tests passed.

8. **Stop the site.** Type `Run npm run stop`. Expected result: `MILF Studios stopped.`

---

## 2. Run on your own computer

These steps are for **Ubuntu 24.04 LTS** (desktop or server). Run every command in a
terminal (press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> on Ubuntu Desktop).

### 2.1 Install the prerequisites (once)

From any folder:

```bash
sudo apt-get update
sudo apt-get install -y git curl build-essential cmake pkg-config libsqlite3-dev ffmpeg fontconfig fonts-dejavu-core
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

Check the versions:

```bash
node --version    # v22.12.0 or newer
cmake --version   # 3.20 or newer
ffmpeg -version | head -n 1
```

### 2.2 Get the code

`<YOUR_REPOSITORY_URL>` means the address of your GitHub repository. On GitHub, open
the repository, click the green **Code** button, and copy the HTTPS address. For this
repository it is `https://github.com/lukas113mokratipkovnica-debug/tv.studio.git`.

From your home folder (`cd ~`):

```bash
git clone <YOUR_REPOSITORY_URL> tv.studio
cd tv.studio
git checkout claude/milf-studios-cloud-setup-ld698x   # skip this after the branch is merged
```

All remaining commands run from this `tv.studio` folder.

### 2.3 Configure, bootstrap, migrate, and add the demo titles

```bash
./scripts/bootstrap.sh
```

This one script:

1. checks for the tools above and installs missing system packages if it can,
2. creates `.env` from `.env.example` (only if `.env` does not exist yet; the defaults
   work as they are, so you do not need to edit anything for local use),
3. installs the exact npm package versions from `package-lock.json`,
4. builds the API into `server/build/`,
5. applies database migrations (`var/data/milf-studios.sqlite3`),
6. renders the demo videos and imports them (`var/media/`).

Expected result: `==> Bootstrap complete`, followed by the Private Access status
(`Owner password: NOT SET` on a new installation). You can run it again at any time, for
example after pulling new code. It keeps your settings, passwords, database, and media.

To run a single step yourself: migrations are `npm run migrate`, and the demo titles are
`./scripts/generate-demo-media.sh`.

### 2.4 Start the site

```bash
npm run dev
```

Expected result, after a few seconds:

```text
MILF Studios is starting at http://127.0.0.1:5173  (API on port 8080). Press Ctrl+C to stop.
```

Open **http://127.0.0.1:5173** in your browser, click **Watch Now**, and the demo movie
plays.

### 2.5 Set the private access passwords

Open a **second** terminal in the `tv.studio` folder (the site keeps running in the
first) and follow steps 1 and 2 of [Private Access Setup](#private-access-setup)
(`npm run access:owner`, then `npm run access:moderator`).

### 2.6 Open the Owner or Moderator Panel

Double-click (or double-tap) the **F** in the **MILF Studios** logo, type a password, and
press **Continue**. Details: step 3 of [Private Access Setup](#private-access-setup).

### 2.7 Stop and restart

- Stop: press <kbd>Ctrl</kbd>+<kbd>C</kbd> in the terminal running `npm run dev`, or run
  `npm run stop` from another terminal in the `tv.studio` folder.
- Restart: `npm run dev`.
- After pulling new code: `./scripts/bootstrap.sh`, then `npm run dev`.

### 2.8 Tests (optional)

```bash
npx playwright install --with-deps chromium   # once, downloads the test browser
npm test
```

The tests start their own instance with a temporary database, temporary media, and
random owner and moderator passwords that exist only in memory; your data is never used.

---

## Private Access Setup

> **Private access ships disabled.** Until you set a password, the F opens the Private
> Access dialog but no password works. Passwords are typed only into a hidden prompt on
> the server. They never go in `.env`, command arguments, Git, the browser's storage, or
> logs, and the database keeps only salted Argon2id hashes.

**How it works.** There is one entrance and one password field. The server compares the
password with both stored hashes and decides the role: the **owner password** opens the
**Owner Panel** (`/owner`), and the **shared moderator password** opens the **Moderator
Panel** (`/moderator`). A wrong password always gets the same message, and there is no
role selector. Moderators share one password, so the activity log records the role plus
a short, non-secret **session ID** (for example `MOD-7Q4KXP`) that ties actions to one
sign-in. It **never identifies an individual moderator**.

Where to run the commands below:

| Where the site runs | Command prefix | Where you type it |
|---|---|---|
| Your computer (development) | `npm run access:owner`, `npm run access:moderator`, or `./server/build/milf-studios-api …` | A terminal in the `tv.studio` folder |
| Ubuntu server (section 4) | `sudo -u milf /opt/milf-studios/server/build/milf-studios-api …` | An SSH session on the server |
| Render (section 4.8) | `milf-studios-api …` | The service's **Shell** tab in the Render dashboard |

Each command below is written for your computer; on a server, use that row's prefix
instead of `./server/build/milf-studios-api`.

### Step 1. Set your owner password privately

```bash
./server/build/milf-studios-api set-owner-password
```

Type a password of at least 12 characters (256 at most), press <kbd>Enter</kbd>, then
type it again. Nothing appears while you type; that is intentional. Expected result:

```text
The owner password is set. Every existing owner session has been signed out.
Open the private entrance by double-clicking (or double-tapping) the F in the MILF Studios logo.
```

The command refuses passwords given as an argument (`--password …`), and refuses a
password identical to the moderator password.

**Upgrading from the single-administrator version:** the database update keeps the
oldest administrator's password as the owner password, so you can sign in with it at
once. Old administrator sessions are signed out. Running Step 1 replaces it.

### Step 2. Set the shared moderator password privately

```bash
./server/build/milf-studios-api set-moderator-password
```

Same prompt; it must differ from the owner password. Expected result:
`The moderator password is set. Every existing moderator session has been signed out.`
Give it to your moderators through a private channel (a password manager's sharing
feature, not chat or email). Check both roles at any time:

```bash
./server/build/milf-studios-api access-status
# Owner password:     set (changed 2026-12-05 09:12 UTC)
# Moderator password: set (changed 2026-12-05 09:13 UTC)
# Active sessions:    0 owner, 0 moderator
```

### Step 3. Open each panel through the F

The header shows **MILF Studios**. Only the letter **F** is the entrance:

- **Desktop:** double-click the **F**. Keyboard: press <kbd>Tab</kbd> until the F is
  outlined, then press <kbd>Enter</kbd> or <kbd>Space</kbd>.
- **iPhone (Safari):** double-tap the **F**. A single tap does nothing, and M, I, L, and
  "Studios" never open it.
- The **Private Access** dialog appears with one password field. Type the owner password
  to reach the **Owner Panel**, or the moderator password for the **Moderator Panel**,
  then press **Continue**. Safari and password managers can save it for this site.
- **Sign Out** is at the top right of both panels. After signing out, the Back button
  and reloading show "This session has ended", never the old data.

A session lasts `SESSION_TTL_HOURS` (12 hours) and ends after `SESSION_IDLE_MINUTES`
(120 minutes) without activity.

### Step 4. Rotate either password and revoke sessions

- **Rotate:** run Step 1 or Step 2 again. The new password works immediately, and every
  open session of **that role only** ends; open tabs show "This session has ended" at
  their next request. Reusing the current password of the other role is refused.
- **Revoke all moderator sessions without changing the password:** in the Owner Panel,
  **Overview → Access → Revoke All Moderator Sessions**, confirm, and the panel shows how
  many sessions ended. From the server:
  `./server/build/milf-studios-api revoke-sessions --role moderator` (or `owner`, or `all`).
- **Turn a role off completely:**
  `./server/build/milf-studios-api disable-access --role moderator` removes that
  password and ends its sessions. Step 2 turns it back on.
- Every change is recorded in **Owner Panel → Activity** (for example "Password set or
  rotated", by "Server console").

### Step 5. Recover owner access from the hosting console

If you forget the owner password or suspect it leaked, open the server's console (SSH on
your Ubuntu server, or **Render dashboard → your service → Shell**) and run Step 1 there:

```bash
milf-studios-api set-owner-password                              # Render Shell
sudo -u milf /opt/milf-studios/server/build/milf-studios-api set-owner-password   # Ubuntu server
```

No email or reset link exists, so only someone with access to the server's console can
recover the owner password. The command also signs out every owner session, which
removes anyone who used the old password. If you are locked out by the sign-in limit
(5 failed attempts per address, 200 overall, per 15 minutes), wait for the time shown in
the message, or restart the service, which clears the limit.

### Step 6. Verify that moderators cannot reach owner data or actions

**In a browser:** sign in with the moderator password, then type `/owner` after the site
address. You land on the Moderator Panel, which shows only live counts and the
playback-problem queue: no analytics, catalog, sessions, passwords, or settings.

**From a terminal** (on your computer, against your site; needs `curl` and `jq`). The
password is read with a hidden prompt into a shell variable, never typed as an argument:

```bash
SITE=https://tv.milf-studios.com          # or http://127.0.0.1:5173 locally
read -rsp 'Moderator password: ' PW; echo
jq -n --arg p "$PW" '{password:$p}' | curl -s -c /tmp/mod.cookies -H 'Content-Type: application/json' \
  --data-binary @- "$SITE/api/private/sign-in" | jq '{role, home}'
unset PW
curl -s -o /dev/null -w 'moderator queue:  %{http_code}\n' -b /tmp/mod.cookies "$SITE/api/ops/incidents"
curl -s -o /dev/null -w 'owner analytics:  %{http_code}\n' -b /tmp/mod.cookies "$SITE/api/owner/stats"
curl -s -o /dev/null -w 'owner catalog:    %{http_code}\n' -b /tmp/mod.cookies "$SITE/api/owner/titles"
curl -s -o /dev/null -w 'signed out:       %{http_code}\n' "$SITE/api/ops/incidents"
rm -f /tmp/mod.cookies
```

Expected result: `{"role": "moderator", "home": "/moderator"}`, then `200`, `403`,
`403`, `401`. The automated tests check every route the same way
(`tests/e2e/private.spec.ts`, "Server-side permissions").

### Who can do what

Enforced by the API on every request, not only hidden in the interface:

| Capability | Signed out | Moderator | Owner |
|---|---|---|---|
| Watch, search, browse | Yes | Yes | Yes |
| Live viewer counts, errors in the last hour | No (401) | Yes | Yes |
| Playback-problem queue: see, acknowledge, resolve, add a note | No (401) | Yes (no viewer messages or internal IDs) | Yes (with details) |
| Analytics, catalog health, system health | No (401) | No (403) | Yes |
| Catalog: create, edit, sources, captions, artwork, publish, delete | No (401) | No (403) | Yes |
| Activity log, session counts, revoke moderator sessions | No (401) | No (403) | Yes |
| Passwords, logs, settings, secrets | Server console only | No | Server console only |

### Security notes

- **Why no passkeys:** passkeys bind a credential to one person's device, but this
  design deliberately uses one shared moderator password and one owner password with a
  server-console recovery path. Adding passkeys would need per-person enrollment and a
  second recovery path; it is not implemented.
- **Phishing risk of password-only access:** a look-alike site can capture a typed
  password. Reduce it by letting a password manager fill the password (it refuses
  look-alike domains), only typing it at `https://tv.milf-studios.com`, rotating at once
  (Step 4) if it was entered anywhere else, and checking **Activity** for sign-ins you do
  not recognize. Rotation immediately ends every session of that role.
- Sessions are random 256-bit tokens stored only as hashes, in an `HttpOnly`,
  `SameSite=Strict` cookie (`Secure` in production) limited to `/api`. Changes also need
  a per-session CSRF token and an allowed `Origin`. Private responses are sent with
  `Cache-Control: no-store`, so the Back button and shared caches never show old data.

---

## Deploy from GitHub to Render

The recommended way to put MILF Studios online. One Render **Docker Web Service** builds
this repository (website and C++ API), serves the site, the API and the media from one
address, and keeps the database and uploads on a persistent disk.

**Costs, before you confirm anything.** A persistent disk needs a paid instance, so this
Blueprint creates two billed items: a **Starter** web service and a **10 GB disk**. Render
shows both, with prices, on the Blueprint review screen; nothing is created or billed until
you click **Deploy Blueprint**. No other paid service is used.

**What you supply: nothing for the first deploy.** The service uses its own
`https://<name>.onrender.com` address automatically. Values you may add later
(**your service → Environment**, then **Manual Deploy**):

| Value | When | Example |
|---|---|---|
| `APP_PUBLIC_URL` | after you connect tv.milf-studios.com | `https://tv.milf-studios.com` |
| `MEDIA_ALLOWED_ORIGINS` | only for video hosted on another HTTPS site | `https://cdn.example.com` |
| `DISCOVERY_COLLECTOR_COMMAND` | already set by `render.yaml`: the daily CineJoy check | `node /app/scripts/cinejoy-collect.mjs --format feed` |
| `DISCOVERY_FEED_TOKEN` | only for a partner feed that needs a key (mark it secret) | from your partner |
| `TMDB_READ_ACCESS_TOKEN` | for posters, backdrops and episode stills from TMDB (secret; see "Artwork from TMDB") | your TMDB API Read Access Token |
| `SEED_DEMO_CONTENT` | set `false` before the first deploy to start with an empty catalog | `false` |

Passwords are never environment variables: you set them in the Shell (step 5).

### Steps

1. **Sign in** at dashboard.render.com and connect your GitHub account when asked.
2. Click **New → Blueprint**, choose the `tv.studio` repository, and pick the **branch**
   to deploy: `main` once this work is merged, or the branch it is on now
   (`claude/milf-studios-cloud-setup-ld698x`). Render reads `render.yaml`.
3. Review the screen: one web service `milf-studios` (Docker, Starter) with the disk
   `milf-studios-data` mounted at `/var/data`. Render asks for one optional value,
   `TMDB_READ_ACCESS_TOKEN` (marked `sync: false` in `render.yaml`, so it is never in
   Git): paste your TMDB API Read Access Token there, or leave it empty and add it
   later (see "Artwork from TMDB"). Click **Deploy Blueprint**: this is the step that
   starts billing.
4. **Wait for the first deploy** (about 10 to 20 minutes: it builds the site, compiles
   and tests the API, and renders the demo videos). In **Logs** you will see
   `First start: creating the database and importing the demo catalog (one time).`
   followed by the server starting. The deploy turns **Live** when `/api/health` answers
   `{"schemaVersion":8,"status":"ok"}` (it only answers after the database migrations
   have finished).
5. **Create your owner credential privately.** Open the service's **Shell** tab and run:

   ```bash
   milf-studios-api set-owner-password
   ```

   Type the password at the hidden prompt, then repeat it (at least 12 characters;
   nothing is shown on screen or saved in the shell history). Expected:
   `The owner password is set. Every existing owner session has been signed out.`
   Optional: `milf-studios-api set-moderator-password` for
   the shared moderator password, and `milf-studios-api access-status` to check.
6. **Find the public URL** at the top of the service page, under its name:
   `https://milf-studios.onrender.com` (Render adds a suffix if that name is taken).
7. **Check the daily catalog check.** Open the Owner Panel → **Catalog Sync**. *Source*
   reads *CineJoy public listing (collector)* and *Next scheduled check* shows the next
   04:00 Europe/Zagreb in UTC. To fill the review queue now instead of waiting, click
   **Run now** (about 5 to 10 minutes). Nothing it finds is published until you add a
   source, confirm the rights and pass the playback check.

8. **Check the TMDB token** (if you entered one). In the **Shell** tab run
   `milf-studios-api artwork-check`. Expected: `TMDB: authenticated (HTTP 200)`. The
   token itself is never printed.

9. **Add the first real film.** In the **Shell** tab run
   `node /app/scripts/import-big-buck-bunny.mjs` (about 1 to 2 minutes; see section 5.5).
   It ends with `Ready: … video.mp4 (251.4 MB, …)` and `Title page: /title/big-buck-bunny`. The film stays on
   the disk across deploys and is never downloaded at startup.

### Check it on your iPhone

1. Open the public URL in Safari. On the first visit the 10-second intro plays once
   (M, I, L, F, then STUDIOS), then the home page unlocks by itself. Refresh: it does not
   play again.
2. Tap a film, tap **Watch Now**, and check the video plays; tap a series and try
   **Play S1:E1**.
3. Scroll down: shelves settle into focus as they arrive near the bottom of the screen,
   and the floating header slides away; scroll up a little and it returns. Tap the
   magnifying glass at the top right and type a title: results appear as you type.
4. Scroll to the bottom: the footer shows *Developed by Lucas*, and the very last line
   is *Special credits to MILF Community*.
5. Double-tap the **F** in the header wordmark, enter your owner password, and you land
   in the Owner Panel. A single tap does nothing.
6. To see the intro again, clear the site's data: **Settings → Apps → Safari → Advanced
   → Website Data**, swipe left on the site, **Delete**.

### Later

- **Updates:** `autoDeploy` is off, so pushes never go live on their own. Click
  **Manual Deploy → Deploy latest commit**. The disk is kept: accounts, passwords,
  catalog edits, uploads, playback history and analytics stay; the demo catalog is never
  imported again (a marker file on the disk records the first import).
- **Custom domain:** **Settings → Custom Domains → Add** `tv.milf-studios.com`, create
  the DNS record Render shows at your DNS provider, wait for the certificate, then set
  `APP_PUBLIC_URL=https://tv.milf-studios.com` and redeploy. The onrender.com address
  keeps working.
- **Troubleshooting:** a deploy that fails before "Live" shows the reason in **Events**
  and **Logs**; the build runs the C++ unit tests and stops on a failure. If the site
  shows no titles after a first start, check the log for `Warning: demo import failed`.
- Moving the service to another region, or deleting it, deletes the disk.

## 3. Values you must supply

For **local development you do not need to change anything**: `.env.example` already
holds working defaults, and the bootstrap copies it to `.env`. The table lists every value
the implementation uses. **Scope** says when you must act: *local* (your computer or the
Claude workspace), *production* (the live server), or *optional* (you can leave the
default).

Placeholders used in this README:

- `<YOUR_REPOSITORY_URL>`: your GitHub repository's HTTPS address (see 2.2).
- `<YOUR_SERVER_IP>`: the public IPv4 address of the server you rent (shown in your
  hosting provider's control panel after you create the server).

| Setting | Where to enter it | When required | Example | How to obtain it | Secret? |
|---|---|---|---|---|---|
| `APP_ENV` | `.env` | production (local default `development` is correct) | `production` | Type it | No |
| `APP_PUBLIC_URL` | `.env` | production (local default is correct) | `https://tv.milf-studios.com` | Your domain | No |
| `BIND_ADDRESS` | `.env` | optional; leave `127.0.0.1` | `127.0.0.1` | Default | No |
| `WEB_PORT` | `.env` | optional; leave `5173` | `5173` | Default | No |
| `API_PORT` | `.env` | optional; leave `8080` (nginx and systemd files expect 8080). If unset, `PORT` is used (Render sets `PORT`) | `8080` | Default | No |
| `WEB_ROOT` | `.env` | production (empty in development, where Vite serves the site) | `/opt/milf-studios/dist` | The folder `npm run build:web` creates | No |
| `MEDIA_ALLOWED_ORIGINS` | `.env` or Render environment | optional; only if you add video, artwork, or captions hosted on another HTTPS site | `https://cdn.example.com` | Your CDN's address (scheme and host only) | No |
| `DATABASE_PATH` | `.env` | production (local default is correct) | `/var/lib/milf-studios/data/milf-studios.sqlite3` | Choose a folder that survives deployments | No |
| `MEDIA_ROOT` | `.env` | production (local default is correct) | `/var/lib/milf-studios/media` | Same as above | No |
| `COOKIE_SECURE` | `.env` | production: `true` (or `auto` with `APP_ENV=production`) | `true` | Type it | No |
| `TRUST_PROXY` | `.env` | production: `true` behind nginx | `true` | Type it | No |
| `SESSION_TTL_HOURS` | `.env` | optional; leave `12` | `12` | Default | No |
| `SESSION_IDLE_MINUTES` | `.env` | optional; leave `120` | `120` | Default | No |
| `LOG_LEVEL` | `.env` | optional; leave `info` (`debug` logs every request) | `info` | Default | No |
| `DEMO_CONTENT` | `.env` | optional; `true` locally, `false` in production | `false` | Choose | No |
| `APP_NAME`, `APP_CREDIT`, `APP_LOCALE`, `APP_TIMEZONE` | `.env` | never; reference values, leave unchanged (the site text is fixed to these) | `en-US`, `UTC` | Default | No |
| Owner password | `set-owner-password` prompt (hidden input) | local and production | at least 12 characters | Your password manager | **Yes** |
| Moderator password (shared) | `set-moderator-password` prompt (hidden input) | only if you have moderators | at least 12 characters, different from the owner password | Your password manager | **Yes** |
| `<YOUR_REPOSITORY_URL>` | `git clone` command | own computer and production | `https://github.com/lukas113mokratipkovnica-debug/tv.studio.git` | GitHub, green **Code** button | No |
| `<YOUR_SERVER_IP>` | DNS record at your domain registrar; `ssh` command | production | `203.0.113.10` | Hosting provider control panel | No |
| DNS access for `milf-studios.com` | Your domain registrar's DNS page | production | A record `tv` → `<YOUR_SERVER_IP>` | Registrar account | Login is secret |
| Email for HTTPS certificate notices | `certbot` prompt | production | `you@example.com` | Your email | No |
| SSH login to the server | Your computer (`~/.ssh/`) | production | key `~/.ssh/id_ed25519` | Hosting provider / `ssh-keygen` | **Yes** |
| GitHub deploy key (only if the repository is private) | Server: `/home/milf/.ssh/` and GitHub, **Settings → Deploy keys** | production | read-only key | `ssh-keygen -t ed25519` on the server | **Yes** |

**Where real secrets belong.** MILF Studios needs no API keys or paid services. The only
application secrets are the owner and moderator passwords: type them only into the
hidden `set-owner-password` / `set-moderator-password` prompts. They are stored in the
database as Argon2id hashes, never in `.env`, command arguments, or Git. Keep SSH keys in `~/.ssh/` (permissions `600`) on the machines that use
them. `.env` contains no secrets, but it is still ignored by Git (`.gitignore`), so each
machine keeps its own copy. Production settings start from `.env.production.example`.

---

## 4. Deploy tv.milf-studios.com

Two paths: **Render** (section 4.8: one Docker service with a persistent disk, no server
to maintain) or **one Ubuntu 24.04 LTS server** (sections 4.1 to 4.7: any provider; 2 CPU,
2 GB RAM, and 40 GB disk is plenty to start), with **nginx** for HTTPS and media, a
**Let's Encrypt** certificate, and the API as a **systemd** service. Nothing here has been
run against a live server or DNS: these are the steps for you to perform.

```text
Visitor ──HTTPS 443──▶ nginx ──┬─ /media/      → /var/lib/milf-studios/media (byte ranges)
                               └─ everything   → 127.0.0.1:8080 (C++ API, systemd)
                                  else            ├─ website from /opt/milf-studios/dist (WEB_ROOT)
                                                  └─ /var/lib/milf-studios/data/*.sqlite3
```

### 4.1 DNS

At your domain registrar, add a record for `milf-studios.com`:

| Type | Name | Value | TTL |
|---|---|---|---|
| A | `tv` | `<YOUR_SERVER_IP>` | 300 |

(Add an `AAAA` record too if your server has an IPv6 address.) Check from your computer:
`dig +short tv.milf-studios.com` must print `<YOUR_SERVER_IP>` before you request the
certificate.

### 4.2 Prepare the server (once)

Log in: `ssh root@<YOUR_SERVER_IP>` (or your provider's sudo user), then:

```bash
apt-get update && apt-get upgrade -y
apt-get install -y git curl build-essential cmake pkg-config libsqlite3-dev ffmpeg fontconfig fonts-dejavu-core nginx certbot python3-certbot-nginx sqlite3 ufw
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw --force enable
useradd --system --create-home --shell /bin/bash milf
mkdir -p /opt/milf-studios /var/lib/milf-studios/data /var/lib/milf-studios/media /var/lib/milf-studios/imports
chown -R milf:milf /opt/milf-studios /var/lib/milf-studios
```

### 4.3 Install the application

```bash
sudo -u milf git clone <YOUR_REPOSITORY_URL> /opt/milf-studios
cd /opt/milf-studios
sudo -u milf cp .env.production.example .env
sudo -u milf ./scripts/bootstrap.sh
sudo -u milf npm run build:web
sudo -u milf ./server/build/milf-studios-api set-owner-password
sudo -u milf ./server/build/milf-studios-api set-moderator-password   # only if you have moderators
```

Expected results: `==> Bootstrap complete`; the web build ends with
`Compressed … assets`; each password command asks twice with hidden input and prints
`The owner password is set.` (or `moderator`). See [Private Access Setup](#private-access-setup).

### 4.4 Start the API as a service

```bash
cp /opt/milf-studios/deploy/systemd/milf-studios-api.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now milf-studios-api
systemctl status milf-studios-api --no-pager    # shows "active (running)"
curl -s http://127.0.0.1:8080/api/health         # {"schemaVersion":8,"status":"ok"}
```

### 4.5 nginx and HTTPS

```bash
cp /opt/milf-studios/deploy/nginx/tv.milf-studios.com.conf /etc/nginx/sites-available/
ln -s /etc/nginx/sites-available/tv.milf-studios.com.conf /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
certbot --nginx -d tv.milf-studios.com --redirect
```

Certbot asks for your email, obtains the certificate, adds HTTPS to the site, and renews
it automatically (`systemctl list-timers | grep certbot` shows the renewal timer).

### 4.6 Post-deployment checks

```bash
curl -s https://tv.milf-studios.com/api/health
# {"schemaVersion":8,"status":"ok"}
curl -sI http://tv.milf-studios.com | head -n 1
# HTTP/1.1 301 Moved Permanently (redirect to HTTPS)
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' -H 'Range: bytes=0-99' https://tv.milf-studios.com/media/library/<a-title-id>/video.mp4
# 206 video/mp4
curl -s -o /dev/null -w '%{http_code}\n' https://tv.milf-studios.com/api/owner/overview
# 401
curl -sI https://tv.milf-studios.com/ | grep -i content-security-policy
# content-security-policy: default-src 'self'; … frame-ancestors 'none'
```

Then, in a browser: open https://tv.milf-studios.com, play a title, double-click the
**F**, enter the owner password, and confirm the Owner Panel counts your playback. In the
browser's developer tools, the `milf_private_session` cookie must show **HttpOnly**,
**Secure**, and **SameSite=Strict**. Then run step 6 of
[Private Access Setup](#private-access-setup).

### 4.7 Persistent data, backups, and updates

- **Data lives outside the code:** the database in `/var/lib/milf-studios/data/` and the
  media in `/var/lib/milf-studios/media/`. Updating or re-cloning `/opt/milf-studios`
  never touches them.
- **Back up the database** (safe while running):
  `sudo -u milf sqlite3 /var/lib/milf-studios/data/milf-studios.sqlite3 ".backup '/var/lib/milf-studios/backup-$(date +%F).sqlite3'"`.
  Copy backups and the media folder to another machine or your provider's snapshots.
- **Update to new code:**

  ```bash
  cd /opt/milf-studios
  sudo -u milf git pull
  sudo -u milf ./scripts/bootstrap.sh
  sudo -u milf npm run build:web
  systemctl restart milf-studios-api
  ```

- **Logs:** `journalctl -u milf-studios-api -f` (API) and `/var/log/nginx/` (nginx).
  Logs never contain passwords, cookies, or session tokens.
- **Database updates** run automatically when the service starts. Before changing a
  populated database, the API saves a copy next to it
  (`milf-studios.sqlite3.pre-v3-<date>.bak`).

### 4.8 Alternative: deploy on Render

See [Deploy from GitHub to Render](#deploy-from-github-to-render): one Docker service
with a persistent disk, no server to maintain.

---

## 5. Add your first movie or episode

Each title is a folder with a `title.json` file plus its media. The importer copies the
files into the library, makes HLS streaming files, creates the poster and backdrop sizes
the website needs, and adds the title to the database.

### 5.1 What to prepare

| File | Requirements |
|---|---|
| `video.mp4` | Any video FFmpeg can read. H.264 video with AAC audio in MP4 is used as-is; other formats are converted automatically (slower). |
| `poster.jpg` | Portrait 2:3, at least 720 × 1080 pixels. Cropped to fit if needed. |
| `backdrop.jpg` | Landscape 16:9, at least 1920 × 1080 pixels (the home page hero image). |
| `captions.en.vtt` | Optional. WebVTT (`.vtt`) or SubRip (`.srt`, converted automatically). |
| `title.json` | The metadata. Start from `examples/import/my-first-movie/title.json`. |

### 5.2 Import a movie (from the repository folder)

```bash
mkdir -p imports
cp -r examples/import/my-first-movie imports/
# Put your files in imports/my-first-movie/ with exactly these names:
#   video.mp4, poster.jpg, backdrop.jpg, captions.en.vtt
# Then edit imports/my-first-movie/title.json: id, name, synopsis, year, genres.
./server/build/milf-studios-api import ./imports/my-first-movie
```

Expected result: `Imported "My First Movie" (my-first-movie).`

`title.json` fields: `id` (lowercase letters, numbers, and hyphens; it becomes the web
address), `kind` (`movie` or `series`), `name`, `synopsis`, `year`, `maturityRating`,
`genres`, `featured` (`true` puts it in the home page hero), `poster`, `backdrop`,
`backdropFocus` (optional, `{ "x": 36, "y": 74 }`: where the subject of the backdrop
sits, in percent of its width and height; phones crop the hero around this point and
the Owner Panel can change it), `video`, `hls` (`true` makes HLS streaming files), and `captions` (file, language, label,
default).

The `imports/` folder is ignored by Git, so large video files never end up in the
repository. Importing the same folder again updates the title. Media is rebuilt only for
files that changed, and viewing statistics are kept.

### 5.3 Add a TV show or a new episode

Copy `examples/import/my-first-series` to `imports/my-first-series`, add `poster.jpg`,
`backdrop.jpg`, and one video per episode (`s01e01.mp4`, `s01e02.mp4`; captions are
optional per episode). Then run:

```bash
./server/build/milf-studios-api import ./imports/my-first-series
```

To **add an episode later**, put its video in the same folder, add an entry to the
`episodes` list in `title.json` (a new `id`, `season`, `episode` number, `name`,
`synopsis`, and `video`), and run the same import command again. Episode stills are taken
from the video automatically unless you add `"still": "s01e03.jpg"`.

### 5.4 Verify playback

1. With `npm run dev` running, open http://127.0.0.1:5173/title/my-first-movie (use your
   `id`).
2. Click **Play**. The video starts and the time advances. Captions appear if you added
   them (choose them with the **CC** button in the player).
3. Or check from the terminal:
   `curl -s http://127.0.0.1:5173/api/playback/my-first-movie` lists the `hls` and `mp4`
   sources and the captions.

In production, put the folder in `/var/lib/milf-studios/imports/` (owned by `milf`) and
run `sudo -u milf /opt/milf-studios/server/build/milf-studios-api import /var/lib/milf-studios/imports/my-first-movie`.
nginx serves the new files immediately; no restart is needed.

### 5.5 Big Buck Bunny (the first verified film)

*Big Buck Bunny* (Blender Foundation, 2008) is the first real, publicly playable film.
It is licensed under Creative Commons Attribution 3.0
(https://creativecommons.org/licenses/by/3.0/; terms at https://peach.blender.org/about/);
the attribution "(c) copyright 2008, Blender Foundation / www.bigbuckbunny.org" and
the film credits are shown on its title page, separately from the site footer.

**One command does the whole import** (download, verify, import, publish):

| Where | Command |
|---|---|
| This repository (local or Claude Code) | `npm run import:big-buck-bunny` (same as `node scripts/import-big-buck-bunny.mjs`) |
| Render: your service → **Shell** tab | `node /app/scripts/import-big-buck-bunny.mjs` |
| Your own server (section 4) | `sudo -u milf node /opt/milf-studios/scripts/import-big-buck-bunny.mjs` |

What it does:

1. Downloads `bbb_sunflower_1080p_30fps_normal.mp4.zip` from download.blender.org
   (the official link on https://peach.blender.org/download/) and the official press kit
   (for the poster) into a temporary staging folder next to the database, resuming an
   interrupted download.
2. Checks each file's exact size and SHA-256 against the values pinned in the script,
   extracts the film with a CRC check, and checks it with ffprobe: H.264 1920 × 1080,
   audio present, 634.6 seconds.
3. Imports it with `milf-studios-api import --preserve-owner-edits`. The H.264 video is
   copied unchanged; the source audio (MP3 and AC-3) becomes AAC stereo, so every
   browser plays the MP4 with byte-range streaming. The new video is written under a
   temporary name and swapped in only when it is complete, so a failed or interrupted
   import leaves the previous working copy playing.
4. Writes `MEDIA_ROOT/library/big-buck-bunny/source.json` (source URL, license URL,
   attribution, checksums) and removes the staging folder.

Running it again is safe: it prints `Already imported and verified` and downloads
nothing. `--force` re-imports; there is still one title and one video file. If the
title already exists, its ID, viewing history and owner edits (name, synopsis, genres,
artwork chosen or locked in the Owner Panel) are kept. The poster is the official press
kit poster (sponsor logos cropped off); the backdrop is a frame from the film at 2:04.

**Disk space:** about 252 MB stays on the disk (video 251.4 MB plus poster and backdrop
sizes). During the import about 900 MB must be free for the temporary files; the script
checks this first and stops with a message if there is not enough. Render's 10 GB disk
is ample.

**It is not part of startup.** Deploys and restarts never download the film; it lives
on the persistent disk (`/var/data/media` on Render), never in Git or the Docker image.

**Confirm it survives a restart (Render):** click **Manual Deploy → Deploy latest
commit** (or **Restart service**). When the deploy is Live, open the Shell and run
`node /app/scripts/import-big-buck-bunny.mjs` again: it must answer
`Already imported and verified` within a second, without downloading. Then open
`https://<your service>.onrender.com/title/big-buck-bunny`, click **Watch Now**, and
check the time advances.

---

## First-visit intro

The first time a browser opens a public page, a 10-second, silent intro plays over the
requested page: four metal letters, M, I, L and F, are thrown from the viewer's position
onto dark frosted glass, STUDIOS is revealed underneath, the studio credits (*Developed by
Lucas*, then *Special credits to MILF Community*) appear in the lower left while the
wordmark holds, then the glass clears and the page unlocks by itself.

- **Once per browser profile.** The flag `milfStudios.introSeen` is stored in
  localStorage when the intro starts, so a refresh, Skip, Back or a closed tab all count.
  Later visits, new tabs and browser restarts open the page directly; the intro code and
  styles are not even downloaded.
- **Skip:** the **Skip intro** button (keyboard reachable) or **Escape**.
- **Reduced motion** (system setting): a brief static wordmark instead of the throws.
- **Never blocks:** if storage is blocked, the site opens normally; any failure, a Back
  navigation, or a tab returning from the background after the 10-second deadline
  unlocks immediately. `/owner`, `/moderator` and `/admin` never show it.
- While it plays, the page underneath loads but cannot scroll, take focus or start video.
- Code: `web/src/lib/intro.ts` (gate, lock, deadline) and `web/src/intro/` (scene).
  Tests: `tests/e2e/intro.spec.ts`. To see it again, clear the site's data in the browser.

## Interface: header, search, signature, and scroll reveal

- **Floating header.** A dark translucent bar inset from the screen edges (and the iPhone
  safe area), with a thin silver edge. It hides after a deliberate scroll down (28 px) and
  returns after 10 px of scrolling up; tiny movements and iOS rubber-banding are ignored.
  It stays visible while search is open or keyboard focus is inside it.
  Code: `web/src/components/Header.tsx`, `web/src/lib/autoHideHeader.ts`.
- **Search.** Only a magnifying glass at the top right, which never moves. The field
  lifts out of the header from that icon towards the left (280 ms, a soft shadow and a
  thin ice-blue edge): its right edge stays put, the icon becomes its right end, and the
  results panel shares the same right edge. Hovering with a mouse opens it without taking
  focus (moving between icon, field and results keeps it open; leaving closes it unless
  you typed or clicked into it). Clicking or tapping opens it and puts the cursor in it,
  so the iPhone keyboard opens at once. Results come from the catalog as you type; Arrow
  keys and Enter choose a result, Escape closes search and returns focus to the icon, and
  a tap outside closes it. On phones the wordmark and Films/Series step aside while it is
  open. An older response never replaces the results of a newer query.
  Code: `web/src/components/HeaderSearch.tsx`.
- **Studio signature.** Now and then, during ordinary browsing, the two studio credits
  type themselves into a small fixed signature in the lower left: first after 60-90
  seconds, then every 5-8 minutes (a new random delay each time), held for two minutes
  and faded out. Only time spent viewing public pages counts: it pauses and hides during
  playback, fullscreen, the intro, the private panels, dialogs, an open search or a
  hidden tab. It never blocks taps, keeps clear of the phone action bar and steps aside
  when the footer credits are on screen. Screen readers use the footer copy; reduced
  motion shows the lines without typing. Code: `web/src/lib/signature.ts`,
  `web/src/components/StudioSignature.tsx`.
- **Footer.** The wordmark with the slogan *Press play. Feel the frame.* beneath it, the
  links, *Developed by Lucas*, the copyright on its own line, and *Special credits to
  MILF Community* as the very last line.
- **Scroll reveal.** Shelves below the opening view wait slightly soft and a few pixels
  low, then settle as they cross a band about 2 cm (64-80 px) above the bottom of the
  screen. One shared IntersectionObserver, no scroll listeners. The hero, direct links,
  focused content, the footer, the player and dialogs are never affected, and reduced
  motion turns it off. Code: `web/src/lib/reveal.ts`.
- **Hero focal point.** Each title can set `backdropFocus` (`title.json`, or the Owner
  API `PATCH /api/owner/titles/{id}` with `{"backdropFocus": {"x": 36, "y": 74}}`); phones
  crop the hero around it so a face stays in frame.

## Daily catalog check

Once a day (default 04:00 Europe/Zagreb) the server checks a listing for new films, new
series and new episodes of existing series, and puts what it finds into
**Owner Panel → Catalog Sync** for review. It never publishes by itself and never copies
stream URLs, access tokens or embedded players.

**CineJoy (cinejoy.pk), checked 2026-12-05.** It has no feed, sitemap or API, and its
listings are rendered in the browser from a third-party movie database. Its `robots.txt`
allows all paths, so `scripts/cinejoy-collect.mjs` reads its **public pages** in a headless
browser and keeps metadata only. It never reads CineJoy's access key, stream links,
player pages (`/watch/…`), images or viewer data.

- **What it covers per run (bounded; listings scroll endlessly, about 20 titles per load):**

  | Listing | What is read |
  |---|---|
  | `/movies` (Popular) | the first 4 loads (about 90 titles) |
  | `/series` (Popular, with *New Seasons Airing*) | the first 4 loads |
  | `/series` On Air and Airing Today | the first 2 loads each (about 50 series) |
  | on-air series pages | up to 25 series: the latest season that has aired episodes, keeping its 10 most recent aired episodes |

  Upcoming episodes (shown with a future date) and unscheduled placeholders are skipped.
  Not covered: titles beyond those windows, earlier seasons, and older episodes of
  long-running shows. Each run records its exact coverage, shown under
  **Source coverage**. Limits: `--movie-loads`, `--series-loads`, `--on-air-series`,
  `--episodes-per-series`.
- **Stable IDs:** CineJoy page addresses carry TMDB IDs (`/movie/603-…-1999`), so
  candidates are keyed `tmdb:movie:603`, `tmdb:series:1399` and
  `tmdb:series:1399:s8e6`. The same title keeps one key across CSV, feed and collector.
  Without an ID, matching falls back to title + original year + type. An episode matches
  its series, then season and episode number. Ambiguous matches go to **Needs review**.
- **Turn it on:** set `DISCOVERY_COLLECTOR_COMMAND=node scripts/cinejoy-collect.mjs --format feed`
  (on Render: `node /app/scripts/cinejoy-collect.mjs --format feed`, already in
  `render.yaml`). It needs Node.js and Chromium on the server: `npm install` provides them
  locally, and the Docker image includes them unless built with
  `--build-arg CINEJOY_COLLECTOR=false`. The collector takes precedence over a partner
  feed URL. `DISCOVERY_COLLECTOR_TIMEOUT_SECONDS` (default 600) stops an attempt that hangs.
- **Catch up by hand:** `node scripts/cinejoy-collect.mjs --format csv --out cinejoy.csv`,
  then `milf-studios-api sync-import cinejoy.csv` (or Owner Panel → Catalog Sync → CSV
  import). Or run the server's own check once: `milf-studios-api sync-now` with
  `DISCOVERY_COLLECTOR_COMMAND` set.
- **First run and reconciliation:** every listed title is compared with the catalog,
  including on the first run. A title seen at the source but missing from the catalog
  goes to review; it is never hidden in a baseline. On later runs, known candidates
  follow the catalog: one you added by hand becomes *Already in catalog*, and one whose
  catalog title was deleted returns to review. Owner decisions are never changed:
  matched, drafted, published, dismissed and duplicate.
- **Dates kept apart:** the listing's release date, the first time a check saw the title
  (`first_discovered_at`), and the first publication here (`published_at`, which drives
  *Recently Added* and *New Episodes*). An old film published today is recently added,
  not a new release.
- **Publication rule:** discovery creates candidates and drafts only. A discovered title
  or episode is published only after three checks: an approved playback source, your
  confirmation that you may stream it, and a successful playback check in the owner
  preview. Once published, it appears at once in Recently Added or New Episodes (the
  card links to the episode), in search and on its series page. Public catalog responses
  are revalidated on every request (`Cache-Control: no-cache` with an ETag), so nothing
  needs a rebuild, a restart or a cache purge.
- **Run now / schedule:** **Run now** (or `milf-studios-api sync-now`) and the 04:00
  schedule call the same code against the same database. One run holds the lock at a time
  (a 15-minute lease, renewed per collector attempt). Failed fetches are retried 3 times
  with backoff. Records and the checkpoint (`last successful check`) are saved in one
  transaction, only after the whole listing was read, so an interrupted run applies
  nothing and the next run picks the items up again. A slot missed while the server was
  down runs shortly after the next start.
- **Catalog Sync shows:** last successful check, next scheduled check, source coverage,
  movies and series discovered, episodes added (of those discovered), titles published,
  items awaiting review, and errors since the last success. After a failed attempt, the
  last error is shown, and the last successful check stays visible.
- **Other sources:** a partner JSON feed (Sources → feed URL, or `sync-feed <url>`), or a
  CSV file. CSV columns (header row required):
  `id,type,title,year,release_date,url,series_id,series_title,season,episode,episode_title`
  with `type` = `movie`, `series` or `episode`. Feed format:
  `{"items":[{"id","type","title","year","releaseDate","url","series":{"id","title"},
  "season","episode","episodeTitle"}],"next":"<same-origin URL>","coverage":{…}}`. An
  optional `DISCOVERY_FEED_TOKEN` is sent as `Authorization: Bearer`. Importing the same
  file twice creates no duplicates.
- **Pause / resume:** the **Pause daily check** button (or `sync-pause` / `sync-resume`).
  To turn the schedule off for the process, set `DISCOVERY_SCHEDULE_ENABLED=false`.
- **Time zone and DST:** `DISCOVERY_TIME` (HH:MM) in `DISCOVERY_TIMEZONE`. 04:00 Zagreb is
  03:00 UTC in winter and 02:00 UTC in summer. A skipped spring time runs at the end of
  the gap; a repeated autumn time runs once.
- **Troubleshoot:** Catalog Sync → Runs shows each run's status and reason:
  `source_unavailable` (CineJoy or the feed unreachable, or the collector timed out),
  `source_denied`, `structure_changed` (pages or feed no longer as expected; collector
  exit code 4), `empty_listing`, `suspicious_drop`, `run_in_progress`. A failed or empty
  run never removes anything. `milf-studios-api sync-status` prints the same summary.

## Artwork from TMDB

Posters, backdrops and episode stills come from TMDB, looked up by each title's stable
ID (`tmdb:movie:<id>` or `tmdb:series:<id>`, taken from the catalog check), never by name.
Before importing, the server checks that TMDB's record has the same title (or original
title) and a release year within one year; otherwise the placement goes to review. CineJoy's
images are never used: CineJoy publishes no reuse terms.

**The token.** The backend reads `TMDB_READ_ACCESS_TOKEN`: the **API Read Access Token**
from themoviedb.org → Settings → API (the long token, not the short "API Key"). It is
sent only by the server, as `Authorization: Bearer …`; it is never stored in the
database, written to logs, returned by the API or included in the web bundle.

- *Your own computer:* put `TMDB_READ_ACCESS_TOKEN=<token>` in `.env` (gitignored) with
  a text editor, then restart the API (`npm run stop`, `npm run dev`).
- *Claude Code cloud environment:* save the token as a **network secret** for host
  `api.themoviedb.org` (environment menu in the session's title bar → Edit → Network
  secrets, Bearer). The network proxy adds it to the server's requests, so `.env` only
  holds a placeholder (`TMDB_READ_ACCESS_TOKEN=proxy-injected`) that turns the provider on.
- *Render:* service → **Environment** → **Add Environment Variable**, key
  `TMDB_READ_ACCESS_TOKEN`, paste the value, then **Save, rebuild, and deploy** (the
  running service only reads it after that deploy).

Check it with `milf-studios-api artwork-check` (one request to TMDB's `/authentication`).

**What it does.** A new draft gets its artwork at once; the daily catalog check (04:00
Europe/Zagreb) refreshes the rest. Each placement is recorded with its provider, source
URL, attribution, reuse status and content hash. Originals are kept once per hash in
`MEDIA_ROOT/artwork/originals/`; the site serves resized variants (posters 240 to 720 px
for mobile and desktop cards, backdrops 640 to 1920 px for the hero, stills 320 and 640).
A portrait image is never used as a backdrop, and a wide one never as a poster.

**Owner choices win.** Uploaded or linked artwork, artwork imported with a title folder,
and anything the owner removed are kept on every sync. Lock or unlock any placement in
Owner Panel → Catalog → the title → *Source and artwork*; that panel also shows the
listing page (`source_page_url`, kept apart from playback sources), lets you correct the
TMDB match, and refresh artwork. Titles with no stable ID, a mismatched record or a
failed download show the branded placeholder and are listed in Catalog Sync → *Artwork*.

Commands: `milf-studios-api artwork-refresh [--title <id>] [--force]` and
`milf-studios-api artwork-status`.

## Reference

### Commands (run from the repository folder)

| Command | What it does |
|---|---|
| `./scripts/bootstrap.sh` | Set up or update everything (safe to repeat) |
| `npm run dev` / `npm run stop` | Start / stop the full development stack |
| `npm run build` | Build the API and the production website (`dist/`) |
| `npm test` | C++ unit tests, then Playwright functional tests on an isolated database |
| `npm run load-test` | Load test (see `TEST-REPORT.md`) |
| `npm run bench:seed` | Build the benchmark catalog in `var/bench/catalog` (2,800 titles, 10,800 episodes, 60,000 playback sessions; deterministic) |
| `npm run bench:serve` | Serve that catalog with the production build on port 18600 (isolated; no TMDB, no daily check) |
| `npm run bench:journeys -- --label=NAME` | Measure the viewer journeys in a browser (desktop and phone profiles) → `test-results/journeys-NAME.json` |
| `npm run bench:stress -- --label=NAME` | Stress test workloads A–D against the bench server → `test-results/stress-NAME.json` |
| `npm run screenshot` | Save screenshots of the running site to `test-results/screenshots/` (as a returning visitor, so the intro never covers them; `SCREENSHOT_URL=http://127.0.0.1:8080` for a production build) |
| `npm run access:owner` | Set or rotate the owner password (hidden input; ends owner sessions) |
| `npm run access:moderator` | Set or rotate the shared moderator password (ends moderator sessions) |
| `npm run access:status` | Show which roles are set up and how many sessions are open |
| `./server/build/milf-studios-api revoke-sessions --role moderator\|owner\|all` | End sessions without changing passwords |
| `./server/build/milf-studios-api disable-access --role moderator\|owner` | Remove a role's password and end its sessions |
| `./server/build/milf-studios-api import FOLDER` | Import a title |
| `npm run import:big-buck-bunny` | Download, verify and import *Big Buck Bunny* (section 5.5; repeatable) |
| `./server/build/milf-studios-api config` | Show the resolved settings |

### Security summary

- Private Access passwords: Argon2id (19 MiB memory, 2 passes); sign-in is limited to 5
  failed attempts per address and 200 overall every 15 minutes (`429` with `Retry-After`).
- Sessions: random 256-bit tokens stored only as BLAKE2b hashes, `HttpOnly` +
  `SameSite=Strict` cookies limited to `/api` (`Secure` in production), 12-hour lifetime
  and 2-hour idle timeout. A new session replaces the old one at every sign-in.
- Every `/api/ops/*` and `/api/owner/*` endpoint checks the session and role on the
  server; private responses use `Cache-Control: no-store, private`. State changes also
  need the per-session CSRF token and an allowed `Origin`.
- Content Security Policy (allows only this site plus `MEDIA_ALLOWED_ORIGINS` for media),
  `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, HSTS in production.
- Owner-supplied media: HTTPS URLs from approved origins only; uploads are checked by
  type and size (artwork up to 10 MB, captions up to 2 MB); catalog text and notes are
  rendered as text, never HTML.
- All SQL uses prepared statements and an allowlist for sorting; database changes go
  through numbered migrations.

### Analytics definitions

- **Playback Starts:** a playback session whose video actually started playing (the
  browser's `playing` event). Repeated start events for the same session are ignored.
- **Watching Now:** sessions that are playing and sent a heartbeat (every 15 seconds) in
  the last 90 seconds. Pausing or finishing removes a viewer immediately. This number is
  live and ignores the selected range.
- **Hours Watched:** time between consecutive events while a session is playing, measured
  on the server clock; gaps longer than 90 seconds, paused time, and seeking are not
  counted, and duplicate events add nothing.
- **Playback Errors:** distinct errors per playback session.
- Ranges cover whole UTC hours (24 hours) or UTC days (7 and 30 days), ending now.
