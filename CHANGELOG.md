# Changelog

All notable changes to PartyHub are listed here. The project follows
[Semantic Versioning](https://semver.org/). The current version is shown on the About page in the app
and in `package.json`.

## 0.1.0

- First version. Touch-friendly bar view with a drinks menu: tap a drink to see its recipe (glass, garnish, ingredients, method), scale the amounts for ×2, ×4 or ×8 portions, filter by category and search by name or ingredient. 17 classic drinks are added on the first start.
- Quick-link buttons at the top of the bar view (karaoke control page and photobooth). Karaoke and photobooth keep running in their own apps; PartyHub only links to them.
- Drinks page (admin): add, edit, delete, show or hide drinks on the bar, edit the quick links.
- SAEM design shared with the photobooth: navy and gold, SAEM fonts, SAEM logo, Danish and English UI.
- Sign-in shared with the photobooth model: password, optional two-factor sign-in with an authenticator app and one-time recovery codes, login history (About > Logins, kept for a year), audit log, rate limiting, 12 hour admin sessions.
- Opening the bar view turns the browser into a kiosk: the admin login is dropped and only the bar token remains, so guests at the screen cannot reach the admin pages.
