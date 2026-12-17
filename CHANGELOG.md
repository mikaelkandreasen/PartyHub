# Changelog

All notable changes to PartyHub are listed here. The project follows
[Semantic Versioning](https://semver.org/). The current version is shown on the About page in the app
and in `package.json`.

## 0.12.2

- **Security:** the Docker image now uses `node:24-alpine` instead of `node:22-alpine` (Node 22 reaches end of life on 30 April 2027). The tests pass on Node 24. The image is also rebuilt and published every Monday, so it picks up new Node and Alpine security fixes. No change to the app itself.

## 0.12.1

- **Updates through Dockhand's update tool:** GitHub Actions now builds and publishes the image to `ghcr.io/mikaelkandreasen/partyhub` after the tests pass on `main`; `compose.yaml` pulls that image (`pull_policy: always`) instead of building on the NUC, so the "Update check failed (401)" warning goes away once the package is public. `compose.build.yaml` is the optional local-build override. No change to the app itself.

## 0.12.0

- **Live updates:** the bar page and the display now get a push (server-sent events) when an order is placed, changed or claimed, or a song is requested, so new orders show within a fraction of a second instead of after up to 8 seconds. Polling stays as a slower fallback, so nothing breaks if the stream is cut (Cloudflare Tunnel supports it).
- **More screens (Admin > Display):** up to six display profiles, each with its own widgets and its own link (`&p=<id>`), e.g. entrance vs. bar. The Song requests widget is now in the list.
- **Shopping list** also shows draught-beer kegs that are nearly empty.

## 0.11.0

- **Works through Wi-Fi drop-outs (bar page):** a drink marked as made while the connection is down is kept on the device (⏳ counter in the top bar), counted straight away on the screen, and sent when the network is back, with its real time and a one-time key so a retry never counts twice. Needs the bar page to be open already; it does not load offline. Migration 9.
- **Automation for Home Assistant** (Admin > Tidsplan): PartyHub POSTs a small JSON message to one webhook when a happy hour or announcement starts/ends, when an order arrives or is ready, and at startup. In Home Assistant use a Webhook trigger. Choose which events to send, send a test, see the last result.

## 0.10.0

- **Guest DJ:** when switched on (Admin > Musik), guests can request a song from the menu (name + song, 5 per 10 minutes per device). Bartenders see the requests in a new "Song requests" dialog and approve, reject or mark them played. Approved requests show on the display (widget "Song requests", can be turned off). PartyHub does not play the songs by itself; the bartender queues them in Sonos or Karaoke Eternal. Migration 8; restore includes the requests.

## 0.9.0

- **Shopping list (Admin > Lager):** what is out or below its warning level, and what a chosen event (or all events) used, with a copy button.
- **Print ticket** on every order (fits an 80 mm receipt printer or a normal printer).
- **"Only mine"** filter in the orders dialog: the orders you took plus the ones nobody has taken.

## 0.8.0

Biggest gaps in the bar workflow first: stock, and who makes which order.

- **Stock in cl (Admin > Lager).** Give an ingredient an amount and every drink made (from the bar page or a finished order) takes its cl from it; undo gives it back. At 0 the ingredient is marked out by itself, so the drinks that need it disappear from the menu; adding stock brings them back. Optional warning level per ingredient raises an alarm (and a webhook message) before it runs out. Ingredients without an amount are not counted, so nothing changes until you start entering amounts. Amounts come from the recipe lines ("5 cl hvid rom"); lines without cl/ml are not deducted. Draught beer keeps its own keg counter.
- **Order notes:** guests can add a short note ("uden is"), shown on the bartender's order card.
- **Claim an order:** "I'll take it" / "Release" on each order; starting an unclaimed order claims it; a second bartender is refused, the admin can take over. Claims are in the order history.
- Migration 7 (`stock_levels`, `pours.used`, `orders.note`, `orders.claimed_by`); restore includes stock levels.

## 0.7.0

Security and stability release ("Foundation"), based on an external review of 0.6.0.

- **PINs are 6-12 digits.** Existing shorter PINs keep working but are flagged "Weak PIN" in Admin and on the new Security tab.
- **Rate limiting in the database**, so it survives restarts: admin login 5 failures / 10 min per address; bartender PIN 5 per address and 30 in total / 10 min. An admin can lift a lock on the Security tab. Note: the global PIN lock can be triggered by anyone who can reach the bar page; it only blocks bartender login for about ten minutes.
- **Sessions:** admin logins are tracked and can be revoked (one, all others, or log out for real); admin sessions end after 4 h idle (`ADMIN_IDLE_MIN`). Bartender logins last 8 h and can all be revoked at once. Old bartender cookies are invalid after upgrading.
- **CSRF:** requests without an Origin header are only accepted if the browser says `Sec-Fetch-Site` is same-origin/none (or sends nothing at all, as curl does).
- **Undo:** a bartender can undo only their own latest drink (15 min); the admin can undo any. Every undo is logged with an optional reason.
- **Orders:** the insert and capacity check is one transaction; orders have a version number (a stale click gets `stale_order` and a refresh); every status change is stored in an order history; a cancelled order can carry a reason that the guest sees; finished order links stop working after 6 h; the bartender list groups orders by table.
- **Display:** choose whether the TV shows full names, first letter only, or only the order number.
- **Statistics:** drinks per hour, per category, per bartender per hour, average wait, undone drinks, and a CSV export (formula-injection safe).
- **Notifications:** optional low-priority webhook messages for new order, order ready, bartender login, startup and failed off-site backup.
- **Off-site backup:** set `BACKUP_PUSH_URL` (and optionally `BACKUP_PUSH_USER/PASS`) to PUT every backup to a WebDAV/Nextcloud folder; status and a "send now" button on the Backup tab. Tested against a simulated server only.
- Migration 6. New `ROADMAP.md` lists what the review suggested that is not built yet.

## 0.6.0

- **Up to 20 draught beers** (was 3). The keg form now has a label above every field (Name, Glass (cl), Keg (liters)) so the headings can no longer sit over the wrong column. On the bar page the beer cards scroll in their own area when there are more than three.
- **Schedule (Admin > Tidsplan):** happy hours and announcements that start and stop by themselves, with weekdays, start and end time (past midnight works), an optional date range and, for happy hours, which drinks they apply to. While one is on, a banner shows on the bar page, the guest menu and the display, and the drinks are marked 🍹. Migration 5 adds the table; restoring a backup includes it.
- **Online cocktail search:** when the search on the bar page matches none of your drinks, PartyHub looks the name up in TheCocktailDB (through the server, so browsers contact nothing else) and shows the recipe. Nothing is saved. Needs internet; `COCKTAIL_API=0` turns it off.
- **Display in full screen:** a button (appears when the mouse or a touch moves), the F key or a double click.
- Browser-tested at 1920x1080, 1366x768, 1024x768, 768x1024 and 390x844. The cocktail search is tested against a simulated service only.

## 0.5.0

- **Several bartenders with their own PINs** (up to 20). Pours and orders record who made them; event statistics are split per bartender. The old single PIN becomes the bartender "Bartender". `PUT /api/settings/pin` is removed in favour of `/api/bartenders`.
- **Restore from the screen:** Download and Restore per daily copy, and *Make a copy now*. A safety copy is taken before a restore; sign-in, two-factor and logs are untouched; older copies restore, newer ones are refused.
- **Monitoring and alarms:** links, Sonos, internet, disk, backup age, kegs and waiting orders, with alarms in Admin and on the bar page and an optional ntfy-compatible webhook. Migration 4 adds the bartenders and alarms tables.
- **Display page** (`/display?k=...`) for a TV: top 10 drinks, karaoke queue (direct from Karaoke Eternal), Sonos queue, photobooth slideshow, menu QR and ready orders. Needs the Photobooth display-feed patch (0.12.0) for pictures.
- Tested in a browser at 1920x1080, 1366x768, 1024x768, 768x1024 and 390x844 (bar, admin tabs, alarms, display) with no overflow. The Karaoke Eternal client was tested against a simulated server only.

## 0.4.0

- **Ordering from the QR menu:** guests choose drinks, type a name and (if the admin wants it) pick a table from the admin's table list, then follow the order on their phone (received, being made, ready) and can cancel while it is new. The bar gets an **Orders** queue with a badge, flash and beep for new orders; *Ready* counts the drinks in the pour counter once. Admin switches: ordering on/off, table required on/off, the table list and an optional menu address for the QR code (a LAN address keeps ordering working without internet). Guests cannot order drinks that are out of stock or not on the active event; limits per phone and on open orders.
- **150-day retention:** audit log, login history, pours and orders are deleted after `RETENTION_DAYS` (default 150). Before, audit log and logins were kept one year.
- **Recipe book** (`/recipes`, linked from Admin > Drinks): a printable page with every recipe, for use without power or internet.
- **Screen sizes:** the three beer cards are compact so the drinks stay visible on a tablet held upright; tested at 1920x1080, 1366x768, 1280x800, 1024x768, 768x1024 and 390x844 on the bar, guest menu, admin and recipe book (no horizontal overflow).
- The guest menu now greys out drinks that are out of stock. `PUT /api/settings` changes only the keys it receives. Export and import include the tables and ordering settings. Migration 3 adds the orders and tables.

## 0.3.0

- **Up to three draught beers** (a fourth is refused).
- **28 more classic cocktails**, in Danish with method and glass: juice based (Screwdriver, Cape Codder, Sea Breeze, Bay Breeze, Sex on the Beach, Madras, Harvey Wallbanger), vodka (Lemon Drop, Kamikaze, Bloody Mary, White and Black Russian), rum (Planter's Punch, Painkiller, Rum Punch, Mai Tai, Hurricane, El Presidente) and gin (Tom Collins, Gin Fizz, Gin Sour, Gimlet, Bee's Knees, White Lady, Bramble, Singapore Sling, Gin Basil Smash, Orange Blossom). When you update, the new drinks are added once; drinks you already have or edited are never touched, and ones you delete later stay deleted.

## 0.2.0

New in the bar view
- **Music (Sonos):** control one Sonos group from the bar page: Sonos favorites (playlists and radio, Spotify through the Sonos app), play/pause/next/previous, a volume slider with a highest-allowed-volume cap, and **scenes** (a favorite plus a volume in one tap). PartyHub talks to the speakers directly on the local network (UPnP, port 1400), so it also works with Sonos S1. Spotify search is not included yet.
- **Stock ("what can I make?")**: tap what has run out; drinks that need it are greyed out with "Missing: ...".
- **Pour counter**: tap "Made" in a recipe (×1/×2/×4/×8 counts all portions), undo within 15 minutes, start again from zero; statistics per event with estimated units.
- **Draught beer tile**: a card per keg with a glass counter, a "snart tomt" warning, tap rinse time and a start-up checklist.
- **Pictures and alcohol**: a picture per drink (resized in the browser, max 400 KB), and estimated units ("genstande") and strength per drink from the ingredient lines.
- **Link status**: a green or red dot on the karaoke and photobooth buttons.
- **Offline cache and always-on screen**: a service worker keeps the last menu and the app files, so the bar page keeps working when the Wi-Fi drops; the screen is kept awake, and the page returns to the start view after one minute without touch.

Events and guests
- **Events** with their own drink list; the active event is highlighted on the bar page and counted in the statistics.
- **Guest menu card** at `/menu`: read-only, no sign-in, no recipes, no stock. QR code on the Events tab, print-friendly.

Security
- **Bartender role**: a shared bartender PIN (stored hashed) opens the bar page only; it can never reach the admin pages or the admin API. The bar page locks with an on-screen number pad after a set time without touch.
- **Mandatory two-factor** for the admin in production: without it an admin session can only reach the two-factor setup (`REQUIRE_2FA=0` opts out).
- **`SESSION_SECRET` is required** in production (at least 16 characters).
- **Cloudflare Access** as a second lock: with `CF_ACCESS_TEAM` and `CF_ACCESS_AUD` set, the admin sign-in and every admin route also verify the Access token (RS256, audience, issuer, expiry) for requests that came through Cloudflare; requests straight from the LAN are not affected.
- Audit log entries are now also removed after one year (login history already was).

Admin and operations
- The admin page now has tabs: Drinks, Events and menu, Bar and draught beer, Music, Backup.
- **Export / import** of drinks (with pictures), links, events, kegs, scenes and settings as one JSON file (no secrets in it).
- **Automatic backups**: a consistent copy of the database every day, the last 7 are kept (`BACKUP_KEEP`).
- Database migration 2 (a copy `partyhub.db.bak-v1` is made first). Nothing is lost when updating from 0.1.0.

## 0.1.0

- First version. Touch-friendly bar view with a drinks menu: tap a drink to see its recipe (glass, garnish, ingredients, method), scale the amounts for ×2, ×4 or ×8 portions, filter by category and search by name or ingredient. 17 classic drinks are added on the first start.
- Quick-link buttons at the top of the bar view (karaoke control page and photobooth). Karaoke and photobooth keep running in their own apps; PartyHub only links to them.
- Drinks page (admin): add, edit, delete, show or hide drinks on the bar, edit the quick links.
- SAEM design shared with the photobooth: navy and gold, SAEM fonts, SAEM logo, Danish and English UI.
- Sign-in shared with the photobooth model: password, optional two-factor sign-in with an authenticator app and one-time recovery codes, login history (About > Logins, kept for a year), audit log, rate limiting, 12 hour admin sessions.
- Opening the bar view turns the browser into a kiosk: the admin login is dropped and only the bar token remains, so guests at the screen cannot reach the admin pages.
