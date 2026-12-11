'use strict';

// The display page (/display): a separate screen for a TV or a second monitor. It shows the drinks top 10, the karaoke
// queue (read from Karaoke Eternal), the music queue (Sonos), photos from the photobooth, orders that are ready and a QR
// code for the menu. It is opened with a secret link (a token), so it needs no sign-in on the TV; the admin can make a
// new link at any time, which closes the old one.

const crypto = require('node:crypto');
const { KaraokeClient, KaraokeError } = require('./ke');
const { Sonos } = require('./sonos');

const WIDGETS = ['top', 'ready', 'music', 'karaoke', 'photos', 'qr', 'requests'];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function registerDisplay(ctx) {
  const { route, ADMIN, PUBLIC, db, row, rows, run, setting, setSetting, audit, U, cfg, str, sonosOf, activeEventId, menuUrl } = ctx;
  const limiter = U.limiter(240, 60 * 1000);

  const token = () => {
    let t = setting('display_token');
    if (!t) { t = crypto.randomBytes(24).toString('base64url'); setSetting('display_token', t); }
    return t;
  };
  const tokenOk = (given) => {
    const a = Buffer.from(String(given || '')); const b = Buffer.from(token());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  // how much of a guest's identity the TV shows next to a ready order: full name + table, first letter only, or only the number
  const NAMES = ['full', 'initial', 'number'];
  const namesMode = () => (NAMES.includes(setting('display_names')) ? setting('display_names') : 'full');
  const shown = (name, tbl, id) => { const m = namesMode(); return m === 'number' ? { name: `#${id}`, table: '' } : m === 'initial' ? { name: `${[...String(name)][0] || ''}.`, table: tbl } : { name, table: tbl }; };
  // display profiles: another screen (entrance, bar TV, ...) with its own set of widgets, opened with &p=<id>
  const MAX_PROFILES = 6;
  const profiles = () => { try { const p = JSON.parse(setting('display_profiles') || '[]'); return Array.isArray(p) ? p : []; } catch { return []; } };
  const widgetsFor = (id) => { const p = profiles().find((x) => x.id === id); return p ? Object.fromEntries(WIDGETS.map((k) => [k, p.widgets[k] !== false])) : widgets(); };
  const widgets = () => { let w = {}; try { w = JSON.parse(setting('display_widgets') || '{}'); } catch { /* defaults */ } return Object.fromEntries(WIDGETS.map((k) => [k, w[k] !== false])); };

  // ---- Karaoke Eternal
  const keOpts = () => ({ url: setting('ke_url') || '', user: setting('ke_user') || '', pass: setting('ke_pass') || '', roomId: Number(setting('ke_room') || 0) });
  const ke = new KaraokeClient(keOpts());
  if (ke.configured && !cfg.noExternal) ke.start();

  // ---- photobooth feed
  const feedUrl = () => (setting('photobooth_feed') || '').replace(/\/+$/, '');
  let photoCache = { at: 0, url: '', list: [], ok: false };
  async function photos() {
    const url = feedUrl();
    if (!url) return { configured: false, items: [] };
    if (photoCache.url === url && Date.now() - photoCache.at < 20000) return { configured: true, ok: photoCache.ok, items: photoCache.list };
    try {
      const r = await fetch(`${url}/photos?limit=40`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error('feed');
      const j = await r.json();
      photoCache = { at: Date.now(), url, ok: true, list: (j.photos || []).filter((p) => ID_RE.test(String(p.id))).slice(0, 40).map((p) => ({ id: p.id, at: p.createdAt || 0 })) };
    } catch { photoCache = { at: Date.now(), url, ok: false, list: photoCache.url === url ? photoCache.list : [] }; }
    return { configured: true, ok: photoCache.ok, items: photoCache.list };
  }

  // ---- music queue (Sonos), cached a few seconds so many screens do not hammer the speaker
  let musicCache = { at: 0, host: '', data: null };
  async function music() {
    const sonos = sonosOf();
    if (!sonos) return { configured: false };
    if (musicCache.host === sonos.host && Date.now() - musicCache.at < 4000 && musicCache.data) return musicCache.data;
    let data;
    try {
      const [status, queue] = await Promise.all([sonos.status(), sonos.queue(10).catch(() => ({ items: [], total: 0, current: 0 }))]);
      data = { configured: true, reachable: true, state: status.state, title: status.title, artist: status.artist, queue: queue.items, queueTotal: queue.total, current: queue.current };
    } catch { data = { configured: true, reachable: false }; }
    musicCache = { at: Date.now(), host: sonos.host, data };
    return data;
  }

  function top10() {
    const ev = activeEventId();
    const where = ev ? 'WHERE event_id = ?' : 'WHERE ts >= ?';
    const arg = ev || Date.now() - 12 * 3600 * 1000;
    const list = rows(`SELECT drink_id AS id, drink_name AS name, COUNT(*) AS n FROM pours ${where} GROUP BY drink_id ORDER BY n DESC, drink_name LIMIT 10`, arg);
    const emoji = Object.fromEntries(rows('SELECT id, emoji FROM drinks').map((d) => [d.id, d.emoji]));
    const total = row(`SELECT COUNT(*) AS n FROM pours ${where}`, arg).n;
    return { scope: ev ? 'event' : 'recent', total, items: list.map((r) => ({ name: r.name, emoji: emoji[r.id] || '', count: r.n })) };
  }

  const authorized = (req, query, admin, bar) => admin || bar || tokenOk(query.get('k'));
  route('GET', '/display', { auth: 'none', page: 'display.html' }, null);
  route('GET', '/api/display/stream', PUBLIC, ({ req, res, query, admin, ip }) => {
    if (limiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    if (!authorized(req, query, admin, ctx.barIdOf(req) !== null)) throw U.httpError(401, 'unauthorized');
    ctx.openStream(req, res);
  });
  route('GET', '/api/display', PUBLIC, async ({ req, res, query, admin, ip }) => {
    if (limiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    limiter.record(ip);
    if (!authorized(req, query, admin, ctx.barIdOf(req) !== null)) throw U.httpError(401, 'unauthorized');
    const w = widgetsFor(query.get('p') || '');
    const ev = activeEventId();
    const [m, p] = await Promise.all([w.music ? music() : null, w.photos ? photos() : null]);
    const ready = w.ready ? rows("SELECT id, name, tbl FROM orders WHERE status = 'ready' ORDER BY updated_at LIMIT 12").map((o) => ({ id: o.id, ...shown(o.name, o.tbl, o.id) })) : [];
    U.sendJson(res, 200, {
      now: Date.now(), widgets: w,
      event: ev ? row('SELECT name, event_date AS date FROM events WHERE id = ?', ev) : null,
      agenda: ctx.agenda ? ctx.agenda() : { active: [], upcoming: [] },
      requests: w.requests && ctx.approvedRequests ? ctx.approvedRequests() : [],
      top: w.top ? top10() : null, ready, music: m, photos: p,
      karaoke: w.karaoke ? ke.snapshot(12) : null,
      menuUrl: w.qr ? `${menuUrl(req)}/menu` : '',
    });
  });
  route('GET', '/api/display/photo/:id', PUBLIC, async ({ req, res, params, query, admin, ip }) => {
    if (limiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    limiter.record(ip);
    if (!authorized(req, query, admin, ctx.barIdOf(req) !== null)) throw U.httpError(401, 'unauthorized');
    const url = feedUrl();
    if (!url || !ID_RE.test(params.id)) throw U.httpError(404, 'not_found');
    let r;
    try { r = await fetch(`${url}/photo/${encodeURIComponent(params.id)}`, { signal: AbortSignal.timeout(8000) }); } catch { throw U.httpError(502, 'photobooth_unreachable'); }
    if (!r.ok) throw U.httpError(r.status === 404 ? 404 : 502, 'not_found');
    const type = String(r.headers.get('content-type') || '');
    if (!/^image\/(jpeg|png|webp)$/.test(type)) throw U.httpError(502, 'not_found');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) throw U.httpError(502, 'not_found');
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=3600' });
    res.end(buf);
  });

  // ---- admin
  const configOut = (req) => ({
    path: `/display?k=${token()}`, url: `${menuUrl(req)}/display?k=${token()}`,
    widgets: widgets(), names: namesMode(),
    profiles: profiles().map((p) => ({ id: p.id, name: p.name, widgets: Object.fromEntries(WIDGETS.map((k) => [k, p.widgets[k] !== false])), path: `/display?k=${token()}&p=${p.id}`, url: `${menuUrl(req)}/display?k=${token()}&p=${p.id}` })),
    ke: { url: setting('ke_url') || '', user: setting('ke_user') || '', passSet: !!setting('ke_pass'), room: Number(setting('ke_room') || 0), status: ke.snapshot(1) },
    photobooth: { feed: setting('photobooth_feed') || '' },
  });
  route('GET', '/api/display/config', ADMIN, ({ req, res }) => U.sendJson(res, 200, configOut(req)));
  route('PUT', '/api/display/config', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req);
    const urlOk = (v) => !v || /^https?:\/\/[^\s]+$/i.test(v);
    if (b.names !== undefined) { if (!NAMES.includes(b.names)) throw U.httpError(400, 'invalid_names'); setSetting('display_names', b.names); }
    if (b.widgets && typeof b.widgets === 'object') setSetting('display_widgets', JSON.stringify(Object.fromEntries(WIDGETS.map((k) => [k, b.widgets[k] !== false]))));
    if (Array.isArray(b.profiles)) {
      if (b.profiles.length > MAX_PROFILES) throw U.httpError(400, 'too_many');
      const used = new Set();
      const list = b.profiles.map((p) => {
        const name = str(p && p.name, 30);
        if (!name) throw U.httpError(400, 'invalid_name');
        let id = /^[a-z0-9-]{1,20}$/.test(String(p.id || '')) ? String(p.id) : (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'skaerm');
        while (used.has(id)) id = `${id.slice(0, 17)}-${used.size + 1}`;
        used.add(id);
        const wd = p.widgets && typeof p.widgets === 'object' ? p.widgets : {};
        return { id, name, widgets: Object.fromEntries(WIDGETS.map((k) => [k, wd[k] !== false])) };
      });
      setSetting('display_profiles', JSON.stringify(list));
    }
    if (b.ke) {
      const keUrl = str(b.ke.url, 200).replace(/\/+$/, '');
      if (!urlOk(keUrl)) throw U.httpError(400, 'invalid_url');
      setSetting('ke_url', keUrl);
      setSetting('ke_user', str(b.ke.user, 80));
      if (typeof b.ke.pass === 'string' && b.ke.pass !== '') setSetting('ke_pass', b.ke.pass.slice(0, 200));
      if (b.ke.clearPass) run("DELETE FROM settings WHERE key = 'ke_pass'");
      const room = Math.round(Number(b.ke.room || 0));
      setSetting('ke_room', String(room > 0 && room < 1e9 ? room : 0));
      ke.configure(keOpts());
    }
    if (b.photobooth) {
      const feed = str(b.photobooth.feed, 300).replace(/\/+$/, '');
      if (!urlOk(feed)) throw U.httpError(400, 'invalid_url');
      setSetting('photobooth_feed', feed);
      photoCache = { at: 0, url: '', list: [], ok: false };
    }
    audit(db, 'admin', ip, 'display_config_updated');
    U.sendJson(res, 200, configOut(req));
  });
  route('POST', '/api/display/token', ADMIN, ({ req, res, ip }) => {
    setSetting('display_token', crypto.randomBytes(24).toString('base64url'));
    audit(db, 'admin', ip, 'display_token_renewed');
    U.sendJson(res, 200, configOut(req));
  });
  route('POST', '/api/display/test', ADMIN, async ({ req, res }) => {
    const what = String((await U.readJson(req)).what || '');
    if (what === 'karaoke') {
      const o = keOpts();
      if (!o.url || !o.user || !o.pass || !o.roomId) throw U.httpError(400, 'ke_not_configured');
      try { U.sendJson(res, 200, await KaraokeClient.probe(o)); } catch (e) { throw U.httpError(502, e instanceof KaraokeError ? e.message : 'ke_unreachable'); }
      return;
    }
    if (what === 'photos') {
      photoCache = { at: 0, url: '', list: [], ok: false };
      const p = await photos();
      if (!p.configured) throw U.httpError(400, 'photobooth_not_configured');
      if (!p.ok) throw U.httpError(502, 'photobooth_unreachable');
      U.sendJson(res, 200, { ok: true, photos: p.items.length });
      return;
    }
    throw U.httpError(400, 'invalid_request');
  });

  void Sonos;
  return { stop() { ke.stop(); } };
}

module.exports = { registerDisplay };
