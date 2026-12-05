# Put MILF Studios online with Render (plain-English guide)

You don't need to install anything on your computer or type any code. Render reads
this GitHub repository, builds the site itself and gives you a web address.

There are two ways to do it:

| | **A. Free test** | **B. The real site** |
|---|---|---|
| Cost | Free | Paid monthly. Render shows the price before you confirm |
| Good for | Seeing the site work on your phone and computer | Running the site for real |
| Keeps your changes | **No.** Each restart puts back the demo films | **Yes.** It has a disk that keeps everything |
| Owner Panel (the hidden **F**) | **No.** You can't set a password on the free plan | **Yes** |
| Speed | Falls asleep after 15 minutes with no visitors. The next visit takes 1 to 2 minutes | Always on |

Start with **A**. When you like what you see, do **B**.

---

## A. Free test (about 20 minutes, most of it waiting)

1. Go to **https://dashboard.render.com** and sign up. Choosing **"GitHub"** to sign in
   is easiest.
2. Click the **+ New** button at the top, then **Web Service**.
3. Under **Git Provider**, click **GitHub**. If Render asks for access, allow it to see the
   repository **tv.studio**. Then click **tv.studio** in the list.
4. Fill in the form. Leave anything not listed here as it is.
   - **Name:** `milf-studios` (any name works; it becomes part of the web address)
   - **Language:** **Docker** (Render usually picks this by itself)
   - **Branch:** `main`
   - **Region:** the one closest to you (for example Frankfurt)
   - **Instance Type:** **Free**
   - Optional: open **Advanced** and set **Health Check Path** to `/api/health`
5. Click **Deploy Web Service** at the bottom.
6. **Wait.** The first build takes about 10 to 20 minutes. It builds the website, compiles
   and tests the server, and makes the demo videos. You'll see text scrolling past in
   **Logs**. That's normal. It's ready when you see:
   - `First start: creating the database and importing the demo catalog (one time).`
   - then a green **Live** label at the top.
7. **Open your site.** The address is at the top of the page, under the name, and looks
   like `https://milf-studios-xxxx.onrender.com`. Click it.

### What to test

- **First visit:** a 10-second intro plays once, then the home page appears. Reload the
  page and the intro does not play again.
- Click a film and then **Watch Now**. The video should play.
- Click a series and then **Play S1:E1**. Let it run a little, then go back to the home
  page. It should offer **Resume**.
- Try the magnifier (search) at the top right and type `glass`.
- Do all of this on your phone too: send yourself the link and open it in Safari or
  Chrome.

### If something goes wrong

- **The build failed (red "Failed"):** open **Logs** and scroll to the first red line.
  Copy the last 30 lines into Claude.
- **The page takes 1 to 2 minutes to open:** the free plan is waking up and reloading the demo films. That's normal.
- **Your test changes disappeared:** that's normal on the free plan (see the table at the
  top).

---

## B. The real site (keeps your data, Owner Panel works)

This setup uses the `render.yaml` file in this repository, which Render calls a
"Blueprint". It creates a paid **Starter** service plus a **10 GB disk** for the database
and videos. Render shows the price on the review screen, and nothing is billed until you
click **Deploy Blueprint**.

If you did test A, delete that free service first: **Settings**, then **Delete Web
Service** at the bottom. This frees up the name.

1. In **https://dashboard.render.com**, click **+ New**, then **Blueprint**.
2. Choose **tv.studio** and the branch **main**. Render finds `render.yaml` by itself.
3. Give the Blueprint a name, for example `milf-studios`.
4. Render asks for **TMDB_READ_ACCESS_TOKEN**. It adds posters from TMDB.
   - If you don't have one, leave the field empty. The site uses its own artwork.
   - You can add it later under **Environment**.
5. Check the price shown, then click **Deploy Blueprint**.
6. Wait 10 to 20 minutes until the service shows **Live**.
7. **Set your owner password.** Open the service, click **Shell** in the left menu, and
   type:

   ```
   milf-studios-api set-owner-password
   ```

   Press Enter, type your password, press Enter, then type it again and press Enter.
   - Nothing appears while you type. That's on purpose.
   - Use at least 12 characters.
   - Never paste the password into chat, email or GitHub.

   It should answer: `The owner password is set.`
8. **Open the Owner Panel.** On your site, **double-click** (on a phone, **double-tap**)
   the letter **F** in "MILF Studios" at the top left. Enter your password, and you land
   in the Owner Panel.
9. Optional: add the free film *Big Buck Bunny*. In **Shell**, type:

   ```
   node /app/scripts/import-big-buck-bunny.mjs
   ```

   Wait 1 to 2 minutes until it says `Ready`.

### Updating the site later

The Blueprint sets **Auto-Deploy** to off, so new code on GitHub doesn't go live by
itself. To put it online, open the service and click **Manual Deploy**, then **Deploy
latest commit**. Your films, settings and password stay on the disk.

### Your own domain (tv.milf-studios.com), later

1. Open the service, then **Settings**, then **Custom Domains**, and add
   `tv.milf-studios.com`.
2. Render shows a DNS record. Add it where you bought the domain.
3. Then, under **Environment**, add `APP_PUBLIC_URL` = `https://tv.milf-studios.com` and
   run **Manual Deploy** again.

More detail is in [README.md](README.md), section "Deploy from GitHub to Render".
