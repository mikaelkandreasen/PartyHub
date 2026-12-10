# Changelog

All notable changes to PartyHub are listed here. The project follows
[Semantic Versioning](https://semver.org/). The current version is shown on the About page in the app
and in `package.json`.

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
