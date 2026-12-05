# MILF Studios

A free streaming website for movies and TV shows. Visitors watch without an account;
progress is saved on their own device. A hidden administrator dashboard shows live and
historical viewing statistics.

- Future production address: **https://tv.milf-studios.com**
- Footer credit: **Developed by Lucas Advanced Technologies**
- Language: English (en-US)

| Part | Technology |
|---|---|
| Website | React 19, TypeScript, Vite 8 (folder `web/`) |
| API and media server | C++20, CMake, cpp-httplib, SQLite, Argon2id (folder `server/`) |
| Video | HLS (native, or hls.js loaded on demand) and MP4, WebVTT captions |
| Tests | C++ unit tests, Playwright functional tests, a Node.js load-test tool |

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
   `curl -s http://127.0.0.1:5173/api/health` prints `{"schemaVersion":1,"status":"ok"}`.

4. **Play the first movie.** Type:

   ```text
   Open http://127.0.0.1:5173 in the workspace browser, click Watch Now, and confirm the video time advances.
   ```

   Expected result: Claude reports that "The Glass Harbor" is playing and the video time
   advances (for example, from 1 second to 4 seconds).

5. **Create your administrator.** Type:

   ```text
   Run: printf '%s\n' 'YOUR-PASSWORD-HERE' | ./server/build/milf-studios-api create-admin --username owner --password-stdin
   ```

   Replace `YOUR-PASSWORD-HERE` with a password of at least 12 characters. Expected
   result: `Administrator "owner" created.` (The chat transcript will contain this
   password, so use a workspace-only password here and a different one in production.
   On your own computer, use `npm run admin:create`, which hides what you type.)

6. **See the pages.** Type:

   ```text
   Run npm run screenshot and show me the screenshots.
   ```

   Expected result: images of the home page, search, a title page, the player, the admin
   sign-in page, and the phone layout, saved in `test-results/screenshots/`.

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

Expected result: `==> Bootstrap complete`. You can run it again at any time, for example
after pulling new code. It keeps your settings, administrators, database, and media.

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

### 2.5 Create the first administrator

Open a **second** terminal in the `tv.studio` folder (the site keeps running in the
first) and run:

```bash
npm run admin:create
```

Type a username, then a password of at least 12 characters twice. Nothing is shown
while you type the password; that is intentional. Expected result:
`Administrator "<name>" created.`

### 2.6 Open the hidden dashboard

The header shows the logo **MILF Studios**. Only the letter **F** opens the dashboard:

- with a mouse: **double-click the F**,
- on a phone or tablet: **double-tap the F**,
- with the keyboard: press <kbd>Tab</kbd> until the F is highlighted, then press
  <kbd>Enter</kbd> or <kbd>Space</kbd>.

A single click on F does nothing, and the other letters never open the dashboard. Sign in
with the administrator you just created. Use **Sign Out** at the top right when you are
done.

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

---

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
| `API_PORT` | `.env` | optional; leave `8080` (nginx and systemd files expect 8080) | `8080` | Default | No |
| `DATABASE_PATH` | `.env` | production (local default is correct) | `/var/lib/milf-studios/data/milf-studios.sqlite3` | Choose a folder that survives deployments | No |
| `MEDIA_ROOT` | `.env` | production (local default is correct) | `/var/lib/milf-studios/media` | Same as above | No |
| `COOKIE_SECURE` | `.env` | production: `true` (or `auto` with `APP_ENV=production`) | `true` | Type it | No |
| `TRUST_PROXY` | `.env` | production: `true` behind nginx | `true` | Type it | No |
| `SESSION_TTL_HOURS` | `.env` | optional; leave `12` | `12` | Default | No |
| `SESSION_IDLE_MINUTES` | `.env` | optional; leave `120` | `120` | Default | No |
| `LOG_LEVEL` | `.env` | optional; leave `info` (`debug` logs every request) | `info` | Default | No |
| `DEMO_CONTENT` | `.env` | optional; `true` locally, `false` in production | `false` | Choose | No |
| `APP_NAME`, `APP_CREDIT`, `APP_LOCALE`, `APP_TIMEZONE` | `.env` | never; reference values, leave unchanged (the site text is fixed to these) | `en-US`, `UTC` | Default | No |
| Administrator username | `create-admin` prompt | local and production | `owner` | Choose one | No |
| Administrator password | `create-admin` prompt (hidden input) | local and production | at least 12 characters | Your password manager | **Yes** |
| `<YOUR_REPOSITORY_URL>` | `git clone` command | own computer and production | `https://github.com/lukas113mokratipkovnica-debug/tv.studio.git` | GitHub, green **Code** button | No |
| `<YOUR_SERVER_IP>` | DNS record at your domain registrar; `ssh` command | production | `203.0.113.10` | Hosting provider control panel | No |
| DNS access for `milf-studios.com` | Your domain registrar's DNS page | production | A record `tv` → `<YOUR_SERVER_IP>` | Registrar account | Login is secret |
| Email for HTTPS certificate notices | `certbot` prompt | production | `you@example.com` | Your email | No |
| SSH login to the server | Your computer (`~/.ssh/`) | production | key `~/.ssh/id_ed25519` | Hosting provider / `ssh-keygen` | **Yes** |
| GitHub deploy key (only if the repository is private) | Server: `/home/milf/.ssh/` and GitHub, **Settings → Deploy keys** | production | read-only key | `ssh-keygen -t ed25519` on the server | **Yes** |

**Where real secrets belong.** MILF Studios needs no API keys or paid services. The only
application secret is the administrator password: type it only into the hidden
`create-admin` prompt. It is stored in the database as an Argon2id hash, never in `.env`
and never in Git. Keep SSH keys in `~/.ssh/` (permissions `600`) on the machines that use
them. `.env` contains no secrets, but it is still ignored by Git (`.gitignore`), so each
machine keeps its own copy. Production settings start from `.env.production.example`.

---

## 4. Deploy tv.milf-studios.com

This is one concrete path for later: **one Ubuntu 24.04 LTS server** (any provider; 2 CPU,
2 GB RAM, and 40 GB disk is plenty to start), **nginx** for HTTPS and static files, a
**Let's Encrypt** certificate, and the API as a **systemd** service. Nothing here has been
run against a live server or DNS: these are the steps for you to perform.

```text
Visitor ──HTTPS 443──▶ nginx ──┬─ /            → /opt/milf-studios/dist (website files)
                               ├─ /media/      → /var/lib/milf-studios/media (byte ranges)
                               └─ /api/        → 127.0.0.1:8080 (C++ API, systemd)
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
sudo -u milf ./server/build/milf-studios-api create-admin
```

Expected results: `==> Bootstrap complete`; the web build ends with `✓ built`; the last
command asks for a username and a hidden password and prints
`Administrator "<name>" created.`

### 4.4 Start the API as a service

```bash
cp /opt/milf-studios/deploy/systemd/milf-studios-api.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now milf-studios-api
systemctl status milf-studios-api --no-pager    # shows "active (running)"
curl -s http://127.0.0.1:8080/api/health         # {"schemaVersion":1,"status":"ok"}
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
# {"schemaVersion":1,"status":"ok"}
curl -sI http://tv.milf-studios.com | head -n 1
# HTTP/1.1 301 Moved Permanently (redirect to HTTPS)
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' -H 'Range: bytes=0-99' https://tv.milf-studios.com/media/library/<a-title-id>/video.mp4
# 206 video/mp4
curl -s -o /dev/null -w '%{http_code}\n' https://tv.milf-studios.com/api/admin/stats
# 401
```

Then, in a browser: open https://tv.milf-studios.com, play a title, double-click the
**F**, sign in, and confirm the dashboard counts your playback. In the browser's developer
tools, the `milf_admin_session` cookie must show **HttpOnly**, **Secure**, and
**SameSite=Strict**.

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
`video`, `hls` (`true` makes HLS streaming files), and `captions` (file, language, label,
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
   them (toggle with **Captions On/Off**).
3. Or check from the terminal:
   `curl -s http://127.0.0.1:5173/api/playback/my-first-movie` lists the `hls` and `mp4`
   sources and the captions.

In production, put the folder in `/var/lib/milf-studios/imports/` (owned by `milf`) and
run `sudo -u milf /opt/milf-studios/server/build/milf-studios-api import /var/lib/milf-studios/imports/my-first-movie`.
nginx serves the new files immediately; no restart is needed.

---

## Reference

### Commands (run from the repository folder)

| Command | What it does |
|---|---|
| `./scripts/bootstrap.sh` | Set up or update everything (safe to repeat) |
| `npm run dev` / `npm run stop` | Start / stop the full development stack |
| `npm run build` | Build the API and the production website (`dist/`) |
| `npm test` | C++ unit tests, then Playwright functional tests on an isolated database |
| `npm run load-test` | Load test (see `TEST-REPORT.md`) |
| `npm run screenshot` | Save screenshots of the running site |
| `npm run admin:create` | Create an administrator (hidden password input) |
| `./server/build/milf-studios-api list-admins` | List administrators |
| `./server/build/milf-studios-api delete-admin --username NAME` | Delete an administrator |
| `./server/build/milf-studios-api import FOLDER` | Import a title |
| `./server/build/milf-studios-api config` | Show the resolved settings |

### Security summary

- Admin passwords: Argon2id (19 MiB memory, 2 passes); sign-in is limited to 5 failed
  attempts per address and 10 per username every 15 minutes.
- Sessions: random 256-bit tokens stored only as BLAKE2b hashes, HttpOnly +
  SameSite=Strict cookies (Secure in production), 12-hour lifetime and 2-hour idle timeout.
- Every `/api/admin/*` endpoint checks the session on the server. Sign-out and other state
  changes also need the per-session CSRF token and an allowed `Origin`.
- All SQL uses prepared statements; database changes go through numbered migrations.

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
