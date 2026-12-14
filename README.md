# PartyHub

Self-hosted control panel for parties, in the SAEM design (the same look and sign-in model as the
photobooth). It runs in a browser on a PC (touch screen friendly) and has:

- a **drinks menu**: tap a drink to see the recipe (with picture, estimated alcohol units), scale it for
  ×2 / ×4 / ×8 portions, count what you make, and see what is out of stock;
- **draught beer** tiles with a glass counter per keg;
- **music**: one Sonos group (also Sonos S1), favorites, volume with a cap, and one-tap scenes;
- **events** with their own drink list, and a **guest menu card** with a QR code for phones;
- **quick links** to the karaoke control page and the photobooth, with a green/red status dot. Those keep
  running in their own apps on the NUC; PartyHub only opens them.

It is not a point-of-sale system: there are no orders, prices or payments.

No npm dependencies: the app uses only Node 22 built-ins (`node:http`, `node:sqlite`).

## Design

Follows the SAEM brand guide, exactly as the photobooth does: navy `#0B1F3A`, gold `#C9A66B` (text only on
navy; dark gold `#8A6A2F` on light backgrounds), stone `#F7F6F2`. SAEM Hand for large short texts, SAEM Normal
for headings, system sans for body text. Colours and fonts are CSS variables at the top of
`public/assets/style.css`; logos are in `public/brand/`, fonts in `public/fonts/` (copied unchanged from the
photobooth repository). The UI is Danish by default and English on request; code and docs are in English.

## Using it

1. Open `http://<host>:8090/admin` and sign in with `ADMIN_PASSWORD`.
2. **Drinks:** add, edit or hide drinks. One ingredient per line, starting with the amount (`5 cl white rum`);
   the amount is what ×2 / ×4 / ×8 multiplies. Hidden drinks stay in the list but are not shown on the bar.
3. **Quick links:** set the addresses of the karaoke page and the photobooth, as your PC reaches them.
4. Click **Open bar view** on the PC at the party. The page is now in kiosk mode: the admin login is dropped
   and only the bar token (24 hours) remains. **Admin** on the bar page leads back to the sign-in.
5. **Two-factor sign-in** is mandatory in production: on the first sign-in you are sent to About > Two-factor
   sign-in. Set it up and keep the recovery codes safe.

### Events and the guest menu
Admin > Events and menu. Create an event, tick its drinks (none ticked = all visible drinks), and make it
active. The page shows a QR code for `<address>/menu`: guests scan it and see the drinks (with picture,
ingredients and estimated units, but no method; drinks that have run out are marked as out). **Open / print the
menu** gives a print-friendly page. Every "Made" tap on the bar page is counted for the active event; the statistics are on the same tab.

### Ordering from the QR menu
Admin > Events and menu > *Ordering from the QR menu*:
- **Allow ordering** turns the order buttons on the guest menu on or off.
- **Guests must pick a table** adds a table drop-down (the list you type below, one table per line, up to 60).
  With it off, guests only type their name.
- **Menu address for the QR code** (optional): e.g. `http://192.168.1.10:8090`. Use the NUC's LAN address so
  the QR code and ordering work on the party's own wifi even when the internet is down (guests must be on that
  wifi). Empty = the normal public address.

A guest taps + on the drinks, presses *Bestil*, types a name (and picks a table) and then follows the order on
the phone: received, being made, ready. They can cancel while it is still *received*. Limits: at most 15 drinks
per order, 10 orders per 10 minutes per phone, 100 open orders. Drinks that are out of stock, or not on the
active event, cannot be ordered.

At the bar, the **Orders** button shows the queue with a number, flashes and beeps when a new order arrives
(the beep starts after the first touch on the screen). Tap *Start*, *Ready* and *Delivered*; *Ready* counts the
drinks in the pour counter and the event statistics, once per order.

### Recipes on paper
Admin > Drinks > *Recipe book (print)* (also `/recipes` for the bar) is a printable page with every active drink
and its method. Print it and keep it at the bar: recipes then work without power and without internet. The bar
page itself also keeps working offline from the cached menu.

### The bar page
- **Made**: in a recipe, tap *Lavet* to count it (with ×4 selected it counts four). The counter in the top bar
  shows the total; tap it to undo the last one (within 15 minutes) or start from zero.
- **Stock**: tap *Lager* and mark what has run out. Drinks that need it are greyed out with the missing
  ingredient. Ingredients are recognised from the ingredient lines (`5 cl white rum` becomes *white rum*); ice
  never counts.
- **Alcohol**: strength and units (1 unit = 12 g pure alcohol) are estimated from the amounts and the spirit
  type in the ingredient lines. They are indicative only. Put the strength in brackets to override it
  (`4 cl liqueur (20%)`). A recipe with an unmeasured top-up ("soda to top") shows units but no strength.
- **Draught beer**: add kegs under Admin > Bar and draught beer (litres and glass size). Each keg gets a card
  with a glass counter, *+1 glas*, *Hane skyllet* (rinse time), *Nyt fad* and a start-up checklist.
- **Offline**: a service worker keeps the app files and the last menu. If the Wi-Fi drops the page shows the
  last menu with a notice; counting and music need the network. The screen is kept awake (Wake Lock works on
  HTTPS or `localhost`; on plain `http://` over the LAN some browsers refuse it, then use the OS power settings).
- **Back to start**: after one minute without touch the page returns to the start view.

### Bartender PIN and lock
Admin > Bar and draught beer: set a shared PIN (4 to 12 digits). A bartender can then open `/login?mode=bar`,
enter the PIN and use the bar page only. The PIN is stored hashed, wrong PINs are rate limited (5 per 10
minutes per IP) and the bar token can never reach the admin pages or the admin API. The bar page locks with an
on-screen number pad after the chosen number of minutes without touch (0 = never). Without a PIN only you can
open the bar page and the lock is off.

### Music (Sonos)
Admin > Music: enter the IP address of one speaker in the group (give it a fixed address in your router) and
press *Test forbindelsen*. PartyHub controls the whole group as one, directly over the local network (UPnP on
port 1400), so it works with Sonos **S1 and S2**. The Sonos cloud API and Spotify's own API cannot be used for
this: the Sonos cloud API is S2 only, and Spotify's API does not list Sonos speakers as playback devices.

- **Content**: playlists, albums and radio stations are the *Sonos favorites* from the Sonos app. Link
  Spotify (Premium) in the Sonos app, add what you want as favorites, and they appear as buttons on the bar page.
- **Volume**: a slider and ± buttons, never above the highest allowed volume you set (also for scenes).
- **Scenes**: a favorite and a volume in one tap, for example *Middag* (jazz, 22) and *Fest* (party mix, 55).
  Lights can be added to scenes later.
- Spotify **search** from the bar page is not included in this version.
- The container must reach the speaker: it needs no special Docker network setting, only a route to the
  speaker's address (normal bridge networking is fine). Speaker discovery (SSDP) is not used.

### Backup
Admin > Backup: **Download export** gives one JSON file with all drinks (with pictures), links, events, kegs,
scenes and settings (never passwords, the PIN or two-factor secrets). **Import** replaces what is in PartyHub
with the file. In addition PartyHub makes a consistent copy of the whole database every day in the data volume
(`/data/backups/partyhub-YYYY-MM-DD.db`) and keeps the last `BACKUP_KEEP` (7). Copy that folder off the NUC if
you want an off-site backup.

**Restore from the screen:** each daily copy has **Download** and **Restore**. *Make a copy now* runs a backup
immediately. Restore replaces drinks, pictures, links, events, pours, kegs, scenes, stock, orders, tables,
bartenders and settings with the chosen copy. Your sign-in, two-factor secrets, the audit log and login history
are never touched. A safety copy (`before-restore-...`, the last 3 are kept) is made first, so a restore can be
undone by restoring that copy. Copies from older versions work; a copy from a *newer* version is refused. There is
no upload: restore only works from copies that are on the server (copy a file into `/data/backups/` to use it).

### Bartenders
Admin > Bar: add up to 20 bartenders, each with a name and their own PIN (4-12 digits, no two alike). Pours and
orders are recorded with the bartender's name and the event statistics show a split per bartender. Entering
another PIN on the bar page switches bartender. A bartender can be switched off or deleted at any time. An
old single PIN from version 0.4 becomes a bartender called "Bartender" on the first start.

### Monitoring and alarms
PartyHub checks every minute: the quick links (a link can be skipped), the Sonos speaker, internet, free disk,
the age of the last backup, kegs that are nearly empty or empty, and orders waiting more than 3 minutes. Open
alarms show as a red bar in Admin and a button on the bar page, and are closed again by themselves. Optionally
send a message to a **webhook** (works with [ntfy](https://ntfy.sh): a plain-text POST with Title, Priority and
Tags headers) when an alarm opens and when it closes; choose *warning*, *critical* or *off* under Admin > Monitor.
A link or the speaker must fail twice, and internet three times, before an alarm opens.

### Display page (TV or second screen)
Admin > Display gives a link and QR code to `/display?k=...`. Open it on a TV or tablet: top 10 drinks of the
active event (or the last 12 hours), karaoke now and next, the Sonos queue, a slideshow of photobooth pictures,
the QR code for the menu, and who has an order ready. It can go full screen (the ⛶ button that appears when you move the mouse or touch the screen, the F key or a double click; Esc leaves). It refreshes every 5 seconds, keeps the screen awake and
shows an *offline* chip if PartyHub cannot be reached. Show or hide each part under Admin > Display. The link is
a secret: **Make new link** closes the old one. The page itself shows no recipes and no controls.

- **Karaoke:** PartyHub signs in to Karaoke Eternal from the server and reads its queue live. Create a separate,
  **non-admin** Karaoke Eternal user for it and enter the address, room, user and password under Admin > Display.
  The password is stored in the settings table of the PartyHub database (so also in the daily copies); it is
  never shown again or returned by the API. The protocol was built from Karaoke Eternal's source code and tested
  only against a simulated server, so use *Save and test* before the party.
- **Photobooth pictures:** the Photobooth app (version 0.12.0 or newer, separate patch) can make a secret,
  read-only feed per event under *Edit event > Display feed*. Paste that address in Admin > Display. PartyHub
  fetches the pictures itself, so Photobooth's login and its no-iframe rule are not touched.
- **Music queue:** read from the Sonos over the local network (no internet needed).

### Schedule and happy hour
Admin > Tidsplan: add a *happy hour* (highlights drinks) or an *announcement* (message only). Choose weekdays (none =
every day), start and end time (an end after midnight belongs to the day it started; the same time twice = all
day), an optional date range, and for a happy hour the drinks it covers (none ticked = all drinks). While an entry
is on, a banner shows on the bar page, the guest menu and the display, and its drinks get a 🍹. Times follow the
server's clock (`TZ`, default Europe/Copenhagen). PartyHub does not handle prices, so the text (for example
"2 for 1") is only shown, not calculated.

### Online cocktail search
If the search box on the bar page finds nothing in your list, PartyHub searches TheCocktailDB for the name (after
a short pause) and shows the recipe. It is English, the measures are as written there, and nothing is saved in
PartyHub. The server makes the request (the browsers contact nothing else) and keeps answers for a day. Set
`COCKTAIL_API=0` to turn it off.

### Internet and music
Everything except music works on the local network: the bar page, recipes, orders (with the LAN address above)
and Sonos control. Streaming from Spotify or radio needs internet; when it is down, music that is already playing
may stop and Sonos favorites will not start. Keep a local source (a music library on the Sonos or a line-in) as a
fallback if music is critical.

## Sign-in and security

- Password (`ADMIN_PASSWORD`), then, when turned on, a 6-digit code from an authenticator app (or a one-time
  recovery code). Five wrong attempts lock the login for ten minutes per IP address.
- Admin sessions last 12 hours; cookies are `HttpOnly`, `SameSite=Lax` and `Secure` behind HTTPS.
- Every login is recorded (time, place, IP, method, device, time on site) under About > Logins; every change
  and failed login is in the Audit log.
- Writes from other websites are refused (origin check), the content security policy allows only the app's own
  scripts, and quick links must start with `http://` or `https://`.
- The admin password is checked first; two-factor is **mandatory** when `NODE_ENV=production` (the Docker image).
  Until it is set up, an admin session can only reach the two-factor setup and sign out.
- `SESSION_SECRET` (at least 16 characters) is required in production, so sessions and bar tokens survive restarts.
- The bartender role (PIN) reaches the bar page and its API only. Guests reach `/menu`, `/api/menu` and their own
  order (by a secret link token) only; they see no recipes and nothing about the system. Orders carry a first
  name only.
- **Retention:** the audit log, login history, pour counts and orders are deleted after `RETENTION_DAYS` (default
  150) days, so statistics older than that disappear. Backups are separate: the last `BACKUP_KEEP` daily copies.
- Optional second lock with **Cloudflare Access** (see below).
- Lost phone and recovery codes: set `RESET_2FA=1`, restart, sign in, turn two-factor on again, remove the variable.

## Deploy (Dockhand) and updating

GitHub builds the image for you: every push to `main` runs the tests and then publishes
`ghcr.io/mikaelkandreasen/partyhub` (tags `latest`, the version, and the commit). Dockhand pulls that image, so its
**update check and Update button work** like for your other containers.

**One-time set-up**
1. Push this version to GitHub and wait for the green *CI* run (Actions tab). The `publish` job creates the package.
2. GitHub > your profile > **Packages** > `partyhub` > *Package settings* > **Change visibility > Public**
   (otherwise Dockhand needs a registry login with a token that has `read:packages`).
3. In Dockhand, add the Git repository `https://github.com/mikaelkandreasen/PartyHub.git` (branch `main`) and create or
   **redeploy** the stack from `compose.yaml` (the existing `partyhub` stack: choose *Pull from Git* and redeploy once).
4. Environment variables (see `.env.example`): required `ADMIN_PASSWORD` and `SESSION_SECRET` (`openssl rand -hex 32`);
   `HOST_PORT` (default **8090**), `KARAOKE_URL`, `PHOTOBOOTH_URL`. Data lives in the `partyhub-data` volume
   (`/data/partyhub.db`); the database is copied to `partyhub.db.bak-vN` before every migration.

**Every later update:** push to GitHub, wait for the green CI run, then press **Update** on the container in Dockhand.
To pin a version instead of `latest`, set `PARTYHUB_VERSION=0.12.1` in the stack's environment.
To build from the checkout instead of pulling: `docker compose -f compose.yaml -f compose.build.yaml up -d --build`.

Optional: publish it through the Cloudflare tunnel like the other SAEM apps, and set `PUBLIC_URL`.
   Set up Cloudflare Access too (next section), because the admin pages are then reachable from the internet.

### Publishing through Cloudflare with Access in front

1. Tunnel: add a public hostname (for example `partyhub.saem.dk`) that points to `http://<nuc>:8090`, and set
   `PUBLIC_URL=https://partyhub.saem.dk`.
2. Zero Trust > Access > Applications > Add > Self-hosted, for the whole hostname. Policy **Allow**: your
   e-mail (add bartenders' e-mails if they should log in from outside the LAN; they still need the PIN).
3. Add a second Self-hosted application with a **Bypass** policy (Include: Everyone) for these destinations,
   so guests can open the menu card: `/menu`, `/api/menu`, `/img/*`, `/assets/*`, `/i18n/*`, `/brand/*`,
   `/fonts/*`, `/sw.js`. The more specific application wins.
4. Copy the application's **Application Audience (AUD) tag** from the first application and your team domain
   (`<team>.cloudflareaccess.com`) into `CF_ACCESS_AUD` and `CF_ACCESS_TEAM`, then redeploy.

With both set, PartyHub itself also checks the Access token (signature, audience, issuer, expiry) on the admin
sign-in and on every admin route for every request that came through Cloudflare, so the admin pages stay closed
even if someone reaches the container around Access (for example by a wrong Access policy). The bar page (PIN)
and the guest menu are not checked by this; they are protected by their own rules. A request straight from your
own LAN does not pass Cloudflare and carries no token, so on the LAN (`http://<nuc>:8090`) the admin password
and two-factor are the lock.

## Develop

```
ADMIN_PASSWORD=admin npm run dev    # http://localhost:3000, data in ./data
npm test                            # node:test, no dependencies
```

Every release bumps `version` in `package.json` and adds an entry to `CHANGELOG.md`; the version is shown in the
footer and on the About page. The first-start drinks are in `seed.json`.

## Security and operations (0.7)

- **PINs** are 6-12 digits. Wrong attempts are counted in the database (admin login 5 / 10 min per address; PIN 5 per address, 30 in total). *Admin > Security* lifts a lock, lists admin sign-ins and can sign devices or all bartenders out.
- **Sessions:** admin 12 h, 4 h idle (`ADMIN_IDLE_MIN`); bartender 8 h.
- **Undo:** bartenders undo only their own latest drink; the admin any. Undos are logged.
- **Orders** are versioned and have a history; a guest's link stops working 6 h after the order is finished.
- **Display names:** Admin > Display chooses full name, initial or number only.
- **Statistics** include per-hour and per-bartender rates and a CSV export.
- **Notifications:** Admin > Alarms can also send new-order/ready/login/startup messages to the webhook.
- **Off-site backup:** `BACKUP_PUSH_URL=https://host/remote.php/dav/files/user/PartyHub` (+ `BACKUP_PUSH_USER`, `BACKUP_PUSH_PASS`) uploads each backup with HTTP PUT. The credentials live only in the environment.

## Stock (0.8)

*Admin > Lager* lists every ingredient found in the recipes. Type how many cl you have; from then on each made drink takes the cl written in its recipe lines. At 0 the ingredient is marked "out" and the drinks that need it are hidden from the bar and the guest menu. "Warn at" raises an alarm before that. Undoing a drink puts the cl back. Guests can leave a note on an order, and bartenders can claim orders.

## Offline and automation (0.11)

- If the Wi-Fi drops while the bar page is open, "Made" still works: drinks wait on the device (⏳) and are sent later with their real time.
- *Admin > Tidsplan > Automation* sends JSON like `{"event":"happy_hour_start","title":"Happy hour","at":1760000000000}` to a webhook. Home Assistant: trigger type "Webhook", method POST.
