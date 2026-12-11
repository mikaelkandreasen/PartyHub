'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./config');
const { openDb, audit } = require('./db');
const { makeAuth } = require('./auth');
const U = require('./util');
const totp = require('./totp');
const { makeCfAccess } = require('./cfaccess');
const { registerFeatures } = require('./features');
const { alcoholStats } = require('./ingredients');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CHANGELOG = path.join(__dirname, '..', 'CHANGELOG.md');
const SEED = path.join(__dirname, '..', 'seed.json');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.ico': 'image/x-icon',
};
const MAX_LINKS = 10;
const MAX_DRINKS = 500;

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const lines = (v, maxItems, maxLen) => (Array.isArray(v) ? v : []).map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9æøå]+/g, '-').replace(/^-+|-+$/g, '') || 'drink';

function createApp(overrides = {}) {
  const cfg = { ...loadConfig(), ...overrides };
  if (!cfg.adminPassword) {
    if (cfg.production) throw new Error('ADMIN_PASSWORD must be set');
    cfg.adminPassword = 'admin';
    console.warn('[warn] ADMIN_PASSWORD not set - using the insecure development default "admin"');
  }
  // Without a fixed secret every restart would sign everyone out, and the bar token would not survive either.
  if (cfg.production && String(cfg.sessionSecret).length < 16) throw new Error('SESSION_SECRET must be set (at least 16 characters, e.g. `openssl rand -hex 32`)');
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const db = openDb(path.join(cfg.dataDir, 'partyhub.db'));
  let barEpochFn = () => 0;
  const auth = makeAuth(cfg, () => barEpochFn());
  const cfAccess = makeCfAccess(cfg);

  const row = (sql, ...args) => db.prepare(sql).get(...args);
  const rows = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const setting = (k) => (row('SELECT value FROM settings WHERE key = ?', k) || {}).value;
  const setSetting = (k, v) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
  barEpochFn = () => Number(setting('bar_epoch') || 0);
  const twofaEnabled = () => !!setting('totp_secret');
  const ticketTries = new Map();
  setInterval(() => ticketTries.clear(), 10 * 60 * 1000).unref();

  // RESET_2FA=1 in the environment switches two-factor off at start-up (lost phone and no recovery codes)
  if (cfg.reset2fa) {
    for (const k of ['totp_secret', 'totp_last_step', 'totp_recovery', 'totp_pending']) run('DELETE FROM settings WHERE key = ?', k);
    audit(db, 'system', null, '2fa_reset_by_env');
    console.warn('[warn] RESET_2FA=1: two-factor login was switched off. Remove the variable again.');
  }

  // First start: fill the menu with a set of classic drinks and the two quick links. Done once; later edits are yours.
  function seed() {
    if (setting('seeded')) return;
    const data = JSON.parse(fs.readFileSync(SEED, 'utf8'));
    const now = Date.now();
    if (!row('SELECT id FROM drinks LIMIT 1')) {
      for (const d of data.drinks) {
        run('INSERT INTO drinks (id, name, emoji, category, glass, garnish, ingredients, steps, note, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)',
          d.id, d.name, d.emoji, d.category, d.glass, d.garnish, JSON.stringify(d.ingredients), JSON.stringify(d.steps), d.note || '', now, now);
      }
    }
    if (!row('SELECT id FROM links LIMIT 1')) {
      const urls = { Karaoke: cfg.karaokeUrl, Photobooth: cfg.photoboothUrl };
      data.links.forEach((l, i) => run('INSERT INTO links (label, icon, url, sort) VALUES (?,?,?,?)', l.label, l.icon, urls[l.label] || l.url, i));
    }
    setSetting('seeded', '1');
    setSetting('seeded_v2', '1');
    audit(db, 'system', null, 'seeded', { drinks: data.drinks.length });
  }
  seed();

  // Update from an older version: add the classic drinks that came with seed version 2 once (existing ids are never touched).
  function seedTopUp() {
    if (setting('seeded_v2')) return;
    const data = JSON.parse(fs.readFileSync(SEED, 'utf8'));
    const now = Date.now();
    let added = 0;
    for (const d of data.drinks.filter((x) => x.seedVersion === 2)) {
      if (row('SELECT id FROM drinks WHERE id = ?', d.id)) continue;
      run('INSERT INTO drinks (id, name, emoji, category, glass, garnish, ingredients, steps, note, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)',
        d.id, d.name, d.emoji, d.category, d.glass, d.garnish, JSON.stringify(d.ingredients), JSON.stringify(d.steps), d.note || '', now, now);
      added++;
    }
    setSetting('seeded_v2', '1');
    audit(db, 'system', null, 'seed_topup', { added });
  }
  seedTopUp();

  // ---------------------------------------------------------------- helpers
  function isHttps(req) {
    return req.headers['x-forwarded-proto'] === 'https' || /"scheme":"https"/.test(String(req.headers['cf-visitor'] || ''));
  }

  // Cross-site writes are refused: an Origin header must match this host (or PUBLIC_URL).
  function sameOrigin(req) {
    const origin = req.headers.origin;
    // No Origin header: allowed for tools like curl, but a browser always says where the request came from, so a
    // browser request that is marked cross-site is refused even without an Origin.
    if (!origin) { const sfs = req.headers['sec-fetch-site']; return !sfs || sfs === 'same-origin' || sfs === 'none'; }
    let host;
    try { host = new URL(origin).host; } catch { return false; }
    const allowed = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean);
    if (cfg.publicUrl) { try { allowed.push(new URL(cfg.publicUrl).host); } catch { /* ignore */ } }
    return allowed.includes(host);
  }

  const cookiesOf = (req) => U.parseCookies(req.headers.cookie);
  // An admin cookie is only good while its login row is open: logging out, being revoked or sitting idle ends it.
  const isAdmin = (req) => {
    const sid = auth.verify(cookiesOf(req)[auth.COOKIE]);
    if (!sid) return null;
    const l = row('SELECT ended_at, last_seen_at FROM admin_logins WHERE id = ?', sid);
    if (!l || l.ended_at) return null;
    if (Date.now() - l.last_seen_at > cfg.adminIdleMs) { endAdminSession(sid, 'timeout'); return null; }
    return sid;
  };
  // Bartender id from the bar cookie: 0 = the admin's kiosk, null = no valid token. A removed or switched-off bartender stops at once.
  const barIdOf = (req) => {
    const id = auth.verifyBar(cookiesOf(req)[auth.BAR_COOKIE]);
    if (id === null || id === 0) return id;
    return row('SELECT id FROM bartenders WHERE id = ? AND active = 1', id) ? id : null;
  };
  const hasBarToken = (req) => barIdOf(req) !== null;

  const drinkOut = (d) => ({
    id: d.id, name: d.name, emoji: d.emoji, category: d.category, glass: d.glass, garnish: d.garnish,
    ingredients: JSON.parse(d.ingredients), steps: JSON.parse(d.steps), note: d.note, active: !!d.active,
    image: d.image_v ? `/img/${encodeURIComponent(d.id)}?v=${d.image_v}` : '',
    alcohol: alcoholStats(JSON.parse(d.ingredients)),
  });
  const linkOut = (l) => ({ label: l.label, icon: l.icon, url: l.url });
  const listDrinks = (onlyActive) => rows(`SELECT * FROM drinks ${onlyActive ? 'WHERE active = 1' : ''} ORDER BY category COLLATE NOCASE, name COLLATE NOCASE`).map(drinkOut);
  const listLinks = () => rows('SELECT * FROM links ORDER BY sort, id').map(linkOut);

  function parseDrinkInput(b) {
    const name = str(b.name, 80);
    if (!name) throw U.httpError(400, 'invalid_name');
    const ingredients = lines(b.ingredients, 40, 120);
    if (!ingredients.length) throw U.httpError(400, 'invalid_ingredients');
    return {
      name,
      emoji: str(b.emoji, 8) || '🍹',
      category: str(b.category, 40) || 'Other',
      glass: str(b.glass, 80),
      garnish: str(b.garnish, 120),
      ingredients,
      steps: lines(b.steps, 30, 400),
      note: str(b.note, 500),
      active: b.active === false || b.active === 0 ? 0 : 1,
    };
  }

  function newDrinkId(name) {
    const base = slug(name).slice(0, 60);
    let id = base;
    for (let n = 2; row('SELECT id FROM drinks WHERE id = ?', id); n++) id = `${base}-${n}`;
    return id;
  }

  function parseLinks(input) {
    if (!Array.isArray(input) || input.length > MAX_LINKS) throw U.httpError(400, 'invalid_link');
    return input.map((l) => {
      const label = str(l && l.label, 40);
      const url = str(l && l.url, 300);
      if (!label || !/^https?:\/\/[^\s]+$/i.test(url)) throw U.httpError(400, 'invalid_link');
      return { label, icon: str(l.icon, 8) || '🔗', url };
    });
  }

  // ---------------------------------------------------------------- routes
  const routes = [];
  function route(method, pattern, opts, handler) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, opts, handler });
  }
  const ADMIN = { auth: 'admin' };
  const BAR = { auth: 'bar' }; // an admin, or the bar token of a kiosk browser
  const PUBLIC = { auth: 'none' };
  const page = (file) => ({ auth: 'none', page: file });
  const adminPage = (file) => ({ auth: 'admin', page: file });
  // Opening the bar view turns this browser into a kiosk: it gets a bar-only token and the admin login is dropped,
  // so guests at the touchscreen cannot reach the admin pages.
  const barPage = (file) => ({ auth: 'bar', page: file, enter: true });

  // --- pages
  route('GET', '/', PUBLIC, ({ res }) => { res.writeHead(302, { Location: '/admin' }); res.end(); });
  route('GET', '/login', page('login.html'), null);
  route('GET', '/admin', adminPage('admin.html'), null);
  route('GET', '/bar', barPage('bar.html'), null);
  route('GET', '/recipes', { auth: 'bar', page: 'recipes.html' }, null);
  route('GET', '/audit', adminPage('audit.html'), null);
  route('GET', '/about', adminPage('about.html'), null);

  // --- static assets
  route('GET', '/assets/:file', PUBLIC, ({ res, params }) => serveStatic(res, 'assets', params.file));
  route('GET', '/i18n/:file', PUBLIC, ({ res, params }) => serveStatic(res, 'i18n', params.file));
  route('GET', '/brand/:file', PUBLIC, ({ res, params }) => serveStatic(res, 'brand', params.file, 3600));
  route('GET', '/fonts/:file', PUBLIC, ({ res, params }) => serveStatic(res, 'fonts', params.file, 86400));
  function serveStatic(res, dir, file, maxAge = 0) {
    if (!/^[A-Za-z0-9._-]+$/.test(file)) throw U.httpError(404, 'not_found');
    let data;
    try { data = fs.readFileSync(path.join(PUBLIC_DIR, dir, file)); } catch { throw U.httpError(404, 'not_found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-cache',
    });
    res.end(data);
  }

  // --- service worker (offline cache for the bar view and the guest menu); must sit at the root to cover every page
  route('GET', '/sw.js', PUBLIC, ({ res }) => {
    const js = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8').replaceAll('__V__', cfg.version);
    res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
    res.end(js);
  });

  // --- health / version
  route('GET', '/healthz', PUBLIC, ({ res }) => {
    row('SELECT 1 AS ok');
    U.sendJson(res, 200, { ok: true, version: cfg.version });
  });
  route('GET', '/api/version', PUBLIC, ({ res }) => U.sendJson(res, 200, { version: cfg.version, build: cfg.gitSha }));
  route('GET', '/api/changelog', ADMIN, ({ res }) => {
    let text = '';
    try { text = fs.readFileSync(CHANGELOG, 'utf8'); } catch { /* optional */ }
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  });

  // --- admin login history: every login is recorded; last_seen_at moves while the session is used
  const lastTouch = new Map();
  function startAdminSession(req, ip, method) {
    const sid = auth.newSid();
    const now = Date.now();
    const cc = String(req.headers['cf-ipcountry'] || '').toUpperCase();
    const country = /^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1' ? cc : null;
    let city = null;
    try { city = req.headers['cf-ipcity'] ? decodeURIComponent(String(req.headers['cf-ipcity'])).slice(0, 80) : null; } catch { /* bad header */ }
    run('INSERT INTO admin_logins (id, started_at, last_seen_at, ip, method, country, city, user_agent) VALUES (?,?,?,?,?,?,?,?)', sid, now, now, ip || '', method, country, city, String(req.headers['user-agent'] || '').slice(0, 200));
    if (U.isPrivateAddr(ip)) run("UPDATE admin_logins SET country = 'LAN' WHERE id = ?", sid);
    else if (cfg.geoLookup && !city) geoLookup(sid, ip);
    return auth.issue(sid);
  }
  function geoLookup(sid, ip) {
    fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code,city`, { signal: AbortSignal.timeout(4000) })
      .then((r) => r.json())
      .then((g) => { if (g && g.success) run('UPDATE admin_logins SET country = COALESCE(country, ?), city = COALESCE(city, ?) WHERE id = ?', g.country_code || null, g.city || null, sid); })
      .catch(() => { /* location is optional */ });
  }
  function touchAdminSession(sid) {
    if (!sid) return;
    const now = Date.now();
    if (now - (lastTouch.get(sid) || 0) < 60000) return;
    lastTouch.set(sid, now);
    if (lastTouch.size > 500) lastTouch.clear();
    run('UPDATE admin_logins SET last_seen_at = ? WHERE id = ? AND ended_at IS NULL', now, sid);
  }
  function endAdminSession(sid, reason) {
    if (!sid) return;
    const now = Date.now();
    run('UPDATE admin_logins SET ended_at = ?, last_seen_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL', now, now, reason, sid);
  }
  route('GET', '/api/logins', ADMIN, ({ res, admin }) => {
    const list = rows('SELECT * FROM admin_logins ORDER BY started_at DESC LIMIT 200').map((l) => ({
      startedAt: l.started_at, lastSeenAt: l.last_seen_at, endedAt: l.ended_at, endReason: l.end_reason, ip: l.ip, method: l.method,
      country: l.country, city: l.city, userAgent: l.user_agent, current: l.id === admin,
    }));
    U.sendJson(res, 200, { logins: list });
  });
  // Active admin sessions: see them, end one, or end all but this one. "Sign all bartenders out" raises the bar epoch.
  const activeSessions = () => rows('SELECT * FROM admin_logins WHERE ended_at IS NULL AND last_seen_at > ? ORDER BY started_at DESC', Date.now() - cfg.adminIdleMs);
  route('GET', '/api/sessions', ADMIN, ({ res, admin }) => U.sendJson(res, 200, {
    idleMinutes: Math.round(cfg.adminIdleMs / 60000),
    sessions: activeSessions().map((l) => ({ id: l.id, startedAt: l.started_at, lastSeenAt: l.last_seen_at, ip: l.ip, method: l.method, country: l.country, city: l.city, userAgent: l.user_agent, current: l.id === admin })),
  }));
  route('POST', '/api/sessions/revoke-others', ADMIN, ({ res, admin, ip }) => {
    let n = 0;
    for (const l of activeSessions()) if (l.id !== admin) { endAdminSession(l.id, 'revoked'); n++; }
    audit(db, 'admin', ip, 'sessions_revoked_others', { n });
    U.sendJson(res, 200, { revoked: n });
  });
  route('POST', '/api/sessions/:id/revoke', ADMIN, ({ res, params, admin, ip }) => {
    const l = row('SELECT id FROM admin_logins WHERE id = ? AND ended_at IS NULL', params.id);
    if (!l) throw U.httpError(404, 'not_found');
    endAdminSession(l.id, 'revoked');
    audit(db, 'admin', ip, 'session_revoked', { own: l.id === admin });
    U.sendJson(res, 200, { ok: true, own: l.id === admin });
  });
  route('POST', '/api/bar-sessions/revoke', ADMIN, ({ res, ip }) => {
    setSetting('bar_epoch', String(barEpochFn() + 1));
    audit(db, 'admin', ip, 'bar_sessions_revoked');
    U.sendJson(res, 200, { ok: true });
  });
  route('POST', '/api/security/unlock', ADMIN, ({ res, ip }) => {
    run('DELETE FROM auth_failures');
    audit(db, 'admin', ip, 'security_unlocked');
    U.sendJson(res, 200, { ok: true });
  });

  // keep login history, audit log, pours and orders for cfg.retentionDays days (150 by default)
  const pruneLogins = () => {
    const cutoff = Date.now() - cfg.retentionDays * 86400000;
    run('DELETE FROM admin_logins WHERE started_at < ?', cutoff);
    run('DELETE FROM audit_log WHERE ts < ?', cutoff);
    run('DELETE FROM pours WHERE ts < ?', cutoff);
    run('DELETE FROM orders WHERE created_at < ?', cutoff);
    run('DELETE FROM order_events WHERE ts < ?', cutoff);
    run('DELETE FROM pour_corrections WHERE ts < ?', cutoff);
    run('DELETE FROM auth_failures WHERE ts < ?', Date.now() - 86400000);
  };
  pruneLogins();
  const pruneTimer = setInterval(pruneLogins, 24 * 3600 * 1000);
  pruneTimer.unref();

  // --- admin session (password, then an authenticator code when two-factor is on)
  // Failed sign-ins are counted in the database, so a restart does not reset them. perIp: failures from one address;
  // global: failures from everybody together (a guess spread over many addresses). reset(ip) forgets one address.
  function failGate(scope, { perIp, perIpMs, global = Infinity, globalMs = perIpMs }) {
    const count = (since, ip) => (ip === undefined
      ? row('SELECT COUNT(*) AS n FROM auth_failures WHERE scope = ? AND ts > ?', scope, since)
      : row('SELECT COUNT(*) AS n FROM auth_failures WHERE scope = ? AND ts > ? AND ip = ?', scope, since, ip)).n;
    return {
      code(ip) {
        const now = Date.now();
        if (global !== Infinity && count(now - globalMs) >= global) return 'locked';
        return count(now - perIpMs, ip || '') >= perIp ? 'too_many_attempts' : null;
      },
      check(ip) { const c = this.code(ip); if (c === 'locked') throw U.httpError(429, `${scope}_locked`); if (c) throw U.httpError(429, c); },
      blocked(ip) { return !!this.code(ip); },
      record(ip) { run('INSERT INTO auth_failures (ts, scope, ip) VALUES (?,?,?)', Date.now(), scope, ip || ''); },
      reset(ip) { run('DELETE FROM auth_failures WHERE scope = ? AND ip = ?', scope, ip || ''); },
    };
  }
  const loginLimiter = failGate('login', { perIp: 5, perIpMs: 10 * 60 * 1000 });
  const pinGate = failGate('pin', { perIp: 5, perIpMs: 10 * 60 * 1000, global: 30, globalMs: 10 * 60 * 1000 });

  // an authenticator code (each 30 s step works once) or a one-time recovery code
  function checkSecondFactor(input) {
    const secret = setting('totp_secret');
    if (!secret) return false;
    const step = totp.verify(secret, input, { lastStep: Number(setting('totp_last_step') || 0) });
    if (step !== null) { setSetting('totp_last_step', String(step)); return 'authenticator'; }
    const hash = totp.hashRecovery(input);
    const list = JSON.parse(setting('totp_recovery') || '[]');
    const i = list.indexOf(hash);
    if (i < 0 || !/[a-f0-9]{10}/i.test(String(input).replace(/[^a-f0-9]/gi, ''))) return false;
    list.splice(i, 1); setSetting('totp_recovery', JSON.stringify(list));
    audit(db, 'admin', null, '2fa_recovery_code_used', { left: list.length });
    return 'recovery';
  }

  route('POST', '/api/login', { auth: 'none', cf: true }, async ({ req, res, ip }) => {
    if (loginLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    const body = await U.readJson(req);
    if (!auth.checkPassword(body.password)) {
      loginLimiter.record(ip);
      audit(db, 'anonymous', ip, 'login_failed');
      throw U.httpError(401, 'wrong_password');
    }
    if (twofaEnabled()) {
      // password is right, but a code from the authenticator app is still needed
      audit(db, 'anonymous', ip, 'login_password_ok_2fa_pending');
      U.sendJson(res, 200, { twofa: true, ticket: auth.issueTicket() });
      return;
    }
    loginLimiter.reset(ip);
    audit(db, 'admin', ip, 'login');
    res.setHeader('Set-Cookie', auth.cookieHeader(startAdminSession(req, ip, 'password'), isHttps(req)));
    U.sendJson(res, 200, { ok: true });
  });
  route('POST', '/api/login/2fa', { auth: 'none', cf: true }, async ({ req, res, ip }) => {
    if (loginLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    const body = await U.readJson(req);
    const id = auth.verifyTicket(body.ticket);
    if (!id || !twofaEnabled()) throw U.httpError(401, 'ticket_expired');
    const tries = (ticketTries.get(id) || 0) + 1;
    ticketTries.set(id, tries);
    if (tries > 5) throw U.httpError(429, 'too_many_attempts');
    const factor = checkSecondFactor(body.code);
    if (!factor) {
      loginLimiter.record(ip);
      audit(db, 'anonymous', ip, 'login_2fa_failed');
      throw U.httpError(401, 'wrong_code');
    }
    ticketTries.delete(id);
    loginLimiter.reset(ip);
    audit(db, 'admin', ip, 'login', { twofa: true });
    res.setHeader('Set-Cookie', auth.cookieHeader(startAdminSession(req, ip, factor === 'recovery' ? 'password+recovery' : 'password+authenticator'), isHttps(req)));
    U.sendJson(res, 200, { ok: true });
  });
  route('POST', '/api/logout', PUBLIC, ({ req, res }) => {
    endAdminSession(isAdmin(req), 'logout');
    res.setHeader('Set-Cookie', auth.cookieHeader('', isHttps(req)));
    U.sendJson(res, 200, { ok: true });
  });
  route('GET', '/api/me', PUBLIC, ({ req, res }) => U.sendJson(res, 200, {
    authenticated: !!isAdmin(req), version: cfg.version, pinLogin: !!row('SELECT 1 AS x FROM bartenders WHERE active = 1'), twofaMissing: !!isAdmin(req) && cfg.require2fa && !twofaEnabled(),
  }));

  // --- two-factor (authenticator app): setup, enable, disable
  route('GET', '/api/2fa', ADMIN, ({ res }) => U.sendJson(res, 200, { enabled: twofaEnabled(), recoveryLeft: JSON.parse(setting('totp_recovery') || '[]').length }));
  route('POST', '/api/2fa/setup', ADMIN, ({ res }) => {
    if (twofaEnabled()) throw U.httpError(409, 'already_enabled');
    const secret = totp.newSecret();
    setSetting('totp_pending', secret);
    let host = 'localhost';
    try { host = new URL(cfg.publicUrl || 'http://localhost').hostname; } catch { /* keep default */ }
    U.sendJson(res, 200, { secret, otpauth: totp.otpauth(secret, 'admin', `PartyHub ${host}`) });
  });
  route('POST', '/api/2fa/enable', ADMIN, async ({ req, res, ip }) => {
    const body = await U.readJson(req);
    const pending = setting('totp_pending');
    if (!pending) throw U.httpError(409, 'no_setup');
    const step = totp.verify(pending, body.code);
    if (step === null) throw U.httpError(401, 'wrong_code');
    const codes = totp.newRecoveryCodes();
    setSetting('totp_secret', pending); setSetting('totp_last_step', String(step));
    setSetting('totp_recovery', JSON.stringify(codes.map(totp.hashRecovery)));
    run("DELETE FROM settings WHERE key = 'totp_pending'");
    audit(db, 'admin', ip, '2fa_enabled');
    U.sendJson(res, 200, { ok: true, recoveryCodes: codes });
  });
  route('POST', '/api/2fa/disable', ADMIN, async ({ req, res, ip }) => {
    const body = await U.readJson(req);
    if (!twofaEnabled()) throw U.httpError(409, 'not_enabled');
    if (!auth.checkPassword(body.password) || !checkSecondFactor(body.code)) { audit(db, 'admin', ip, '2fa_disable_failed'); throw U.httpError(401, 'wrong_code'); }
    for (const k of ['totp_secret', 'totp_last_step', 'totp_recovery', 'totp_pending']) run('DELETE FROM settings WHERE key = ?', k);
    audit(db, 'admin', ip, '2fa_disabled');
    U.sendJson(res, 200, { ok: true });
  });

  // --- drinks (admin)
  route('GET', '/api/drinks', ADMIN, ({ res }) => U.sendJson(res, 200, { drinks: listDrinks(false) }));
  route('POST', '/api/drinks', ADMIN, async ({ req, res, ip }) => {
    if (row('SELECT COUNT(*) AS n FROM drinks').n >= MAX_DRINKS) throw U.httpError(400, 'too_many');
    const d = parseDrinkInput(await U.readJson(req));
    const id = newDrinkId(d.name);
    const now = Date.now();
    run('INSERT INTO drinks (id, name, emoji, category, glass, garnish, ingredients, steps, note, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      id, d.name, d.emoji, d.category, d.glass, d.garnish, JSON.stringify(d.ingredients), JSON.stringify(d.steps), d.note, d.active, now, now);
    audit(db, 'admin', ip, 'drink_created', { id, name: d.name });
    U.sendJson(res, 201, drinkOut(row('SELECT * FROM drinks WHERE id = ?', id)));
  });
  route('PUT', '/api/drinks/:id', ADMIN, async ({ req, res, params, ip }) => {
    if (!row('SELECT id FROM drinks WHERE id = ?', params.id)) throw U.httpError(404, 'not_found');
    const d = parseDrinkInput(await U.readJson(req));
    run('UPDATE drinks SET name = ?, emoji = ?, category = ?, glass = ?, garnish = ?, ingredients = ?, steps = ?, note = ?, active = ?, updated_at = ? WHERE id = ?',
      d.name, d.emoji, d.category, d.glass, d.garnish, JSON.stringify(d.ingredients), JSON.stringify(d.steps), d.note, d.active, Date.now(), params.id);
    audit(db, 'admin', ip, 'drink_updated', { id: params.id, name: d.name });
    U.sendJson(res, 200, drinkOut(row('SELECT * FROM drinks WHERE id = ?', params.id)));
  });
  route('DELETE', '/api/drinks/:id', ADMIN, ({ res, params, ip }) => {
    const d = row('SELECT id, name FROM drinks WHERE id = ?', params.id);
    if (!d) throw U.httpError(404, 'not_found');
    run('DELETE FROM drinks WHERE id = ?', params.id);
    audit(db, 'admin', ip, 'drink_deleted', { id: d.id, name: d.name });
    U.sendJson(res, 200, { ok: true });
  });

  // --- quick links (admin): the whole list is replaced in one go
  route('GET', '/api/links', ADMIN, ({ res }) => U.sendJson(res, 200, { links: listLinks() }));
  route('PUT', '/api/links', ADMIN, async ({ req, res, ip }) => {
    const links = parseLinks((await U.readJson(req)).links);
    db.exec('BEGIN');
    try {
      run('DELETE FROM links');
      links.forEach((l, i) => run('INSERT INTO links (label, icon, url, sort) VALUES (?,?,?,?)', l.label, l.icon, l.url, i));
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(db, 'admin', ip, 'links_updated', { count: links.length });
    U.sendJson(res, 200, { links });
  });

  // --- audit log
  route('GET', '/api/audit', ADMIN, ({ res, query }) => {
    const before = Number(query.get('before')) || Number.MAX_SAFE_INTEGER;
    const limit = Math.min(Number(query.get('limit')) || 100, 500);
    const entries = rows('SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?', before, limit)
      .map((r) => ({ id: r.id, ts: r.ts, actor: r.actor, ip: r.ip, action: r.action, detail: r.detail ? JSON.parse(r.detail) : null }));
    U.sendJson(res, 200, { entries });
  });

  const features = registerFeatures({
    route, ADMIN, BAR, PUBLIC, page, db, row, rows, run, setting, setSetting, audit, U, cfg, auth, isHttps, str,
    parseDrinkInput, parseLinks, listDrinks, listLinks, newDrinkId, drinkOut, barIdOf, pinGate,
  });

  // ---------------------------------------------------------------- dispatcher
  const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

  async function handle(req, res) {
    const ip = U.clientIp(req);
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CSP);
    try {
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      let matched = null;
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        matched = { r, params };
        break;
      }
      if (!matched) throw U.httpError(pathMatched ? 405 : 404, pathMatched ? 'method_not_allowed' : 'not_found');
      const { r, params } = matched;

      if (method !== 'GET' && !sameOrigin(req)) throw U.httpError(403, 'bad_origin');
      const admin = isAdmin(req);
      // Requests that came through Cloudflare (they carry cf-ray) or from a public address must show the Access token.
      // A request straight from the LAN does not pass Cloudflare, so there is no token; it is protected by the password and two-factor.
      if (cfAccess && (r.opts.auth === 'admin' || r.opts.cf) && (req.headers['cf-ray'] || req.headers['cf-connecting-ip'] || !U.isPrivateAddr(req.socket.remoteAddress)) && !(await cfAccess.check(req))) throw U.httpError(403, 'access_required');
      if (admin && r.opts.auth === 'admin') touchAdminSession(admin);
      let allowed = true;
      if (r.opts.auth === 'admin') allowed = !!admin;
      else if (r.opts.auth === 'bar') allowed = !!admin || hasBarToken(req);
      if (!allowed) {
        if (r.opts.page) {
          res.writeHead(302, { Location: `/login?next=${encodeURIComponent(url.pathname)}${url.pathname === '/bar' ? '&mode=bar' : ''}` });
          return res.end();
        }
        throw U.httpError(401, 'unauthorized');
      }
      // Mandatory two-factor: until it is set up an admin session can only reach the 2FA setup and sign out.
      if (admin && r.opts.auth === 'admin' && cfg.require2fa && !twofaEnabled() && !/^\/(about|assets\/.*|i18n\/.*|brand\/.*|fonts\/.*|api\/(2fa(\/.*)?|logout|me|version|changelog))$/.test(url.pathname)) {
        if (r.opts.page) { res.writeHead(302, { Location: '/about?setup2fa=1#twofa' }); return res.end(); }
        throw U.httpError(403, 'twofa_required');
      }
      if (r.opts.page) {
        // The version in every asset URL means a new release is never served from an old cached copy.
        const html = fs.readFileSync(path.join(PUBLIC_DIR, 'pages', r.opts.page), 'utf8')
          .replaceAll('__V__', encodeURIComponent(cfg.version))
          .replaceAll('__LANG__', cfg.defaultLang);
        const headers = { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' };
        if (r.opts.enter) {
          const cookies = [auth.barCookieHeader(auth.issueBar(admin ? 0 : barIdOf(req) || 0), isHttps(req))];
          if (admin) {
            endAdminSession(admin, 'bar');
            cookies.push(auth.cookieHeader('', isHttps(req)));
            audit(db, 'admin', ip, 'bar_mode_entered');
          }
          headers['Set-Cookie'] = cookies;
        }
        res.writeHead(200, headers);
        return res.end(html);
      }
      await r.handler({ req, res, params, query: url.searchParams, ip, admin });
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      const status = err.status || 500;
      if (status >= 500 && status !== 502) console.error('[error]', req.method, req.url, err);
      U.sendJson(res, status, { error: err.status ? err.code : 'internal_error' });
    }
  }

  const server = http.createServer(handle);
  server.keepAliveTimeout = 65000;

  return {
    cfg, db, server,
    listen(port = cfg.port) {
      return new Promise((resolve) => server.listen(port, () => resolve(server.address().port)));
    },
    close() {
      clearInterval(pruneTimer);
      features.stop();
      return new Promise((resolve) => {
        server.close(() => { db.close(); resolve(); });
        server.closeAllConnections?.();
      });
    },
  };
}

if (require.main === module) {
  const app = createApp();
  app.listen().then((port) => {
    console.log(`PartyHub v${app.cfg.version} (${app.cfg.gitSha}) listening on :${port}, data in ${app.cfg.dataDir}`);
  });
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createApp };
