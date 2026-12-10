# PartyHub

Self-hosted control panel for parties, in the SAEM design (the same look and sign-in model as the
photobooth). It runs in a browser on a PC (touch screen friendly) and has:

- a **drinks menu**: tap a drink to see the recipe, scale it for ×2 / ×4 / ×8 portions;
- **quick links** to the karaoke control page and the photobooth. Those keep running in their own apps on
  the NUC; PartyHub only opens them.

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
5. Turn on **two-factor sign-in** under About > Two-factor sign-in and keep the recovery codes safe.

## Sign-in and security

- Password (`ADMIN_PASSWORD`), then, when turned on, a 6-digit code from an authenticator app (or a one-time
  recovery code). Five wrong attempts lock the login for ten minutes per IP address.
- Admin sessions last 12 hours; cookies are `HttpOnly`, `SameSite=Lax` and `Secure` behind HTTPS.
- Every login is recorded (time, place, IP, method, device, time on site) under About > Logins; every change
  and failed login is in the Audit log.
- Writes from other websites are refused (origin check), the content security policy allows only the app's own
  scripts, and quick links must start with `http://` or `https://`.
- Lost phone and recovery codes: set `RESET_2FA=1`, restart, sign in, turn two-factor on again, remove the variable.

## Deploy (Dockhand, from Git)

1. In Dockhand add the Git repository `https://github.com/mikaelkandreasen/PartyHub.git` (branch `main`).
2. Create a stack from it with the default compose file `compose.yaml`; the image is built from the repository.
3. Environment variables (see `.env.example`): required `ADMIN_PASSWORD`; recommended `SESSION_SECRET`
   (`openssl rand -hex 32`); `HOST_PORT` (default **8090**, because Karaoke Eternal normally uses 8085),
   `KARAOKE_URL` and `PHOTOBOOTH_URL` for the first-start links.
4. Deploy and check `http://<host>:<HOST_PORT>/healthz`. Data lives in the `partyhub-data` volume
   (`/data/partyhub.db`); the database is copied to `partyhub.db.bak-vN` before every migration.
5. Optional: publish it through the Cloudflare tunnel like the other SAEM apps, and set `PUBLIC_URL`.

## Develop

```
ADMIN_PASSWORD=admin npm run dev    # http://localhost:3000, data in ./data
npm test                            # node:test, no dependencies
```

Every release bumps `version` in `package.json` and adds an entry to `CHANGELOG.md`; the version is shown in the
footer and on the About page. The first-start drinks are in `seed.json`.
