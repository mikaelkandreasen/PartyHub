'use strict';

// Routes added in 0.2: bar PIN, settings, events and the guest menu, stock, pour counter, kegs, drink images,
// Sonos music and scenes, link status, export/import and automatic backups.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Sonos, SonosError, validHost } = require('./sonos');
const { alcoholStats, stockKeys, parseIngredient } = require('./ingredients');
const { registerMonitor } = require('./monitor');
const { registerDisplay } = require('./display');
const { registerAutomation } = require('./automation');
const { registerSchedule } = require('./schedule');
const { registerCocktails } = require('./cocktails');

const MAX_IMAGE = 400 * 1024;
const MAX_KEGS = 20;
const IMAGE_TYPES = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'image/webp': (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' };
const sniffOk = (mime, buf) => !!IMAGE_TYPES[mime] && buf.length > 12 && IMAGE_TYPES[mime](buf);

function registerFeatures(ctx) {
  const { route, ADMIN, BAR, PUBLIC, page, db, row, rows, run, setting, setSetting, audit, U, cfg, auth, isHttps, str, parseDrinkInput, parseLinks, listDrinks, listLinks, newDrinkId, drinkOut, barIdOf, pinGate } = ctx;
  let eventHook = () => {};
  const notifyEvent = (key, params) => { try { Promise.resolve(eventHook(key, params)).catch(() => {}); } catch { /* notifications never break a request */ } };
  const actor = (admin) => (admin ? 'admin' : 'bar');
  const num = (v, min, max, def) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  // ------------------------------------------------------------ bartenders (each with an own PIN)
  const MAX_BARTENDERS = 20;
  const hashPin = (pin) => { const salt = crypto.randomBytes(16); return `${salt.toString('hex')}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`; };
  const pinMatches = (pin, stored) => {
    const [salt, hash] = String(stored).split(':');
    const got = crypto.scryptSync(String(pin ?? ''), Buffer.from(salt, 'hex'), 32);
    return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
  };
  const bartenderByPin = (pin) => rows('SELECT * FROM bartenders WHERE active = 1 ORDER BY id').find((b) => pinMatches(pin, b.pin_hash)) || null;
  const pinSet = () => !!row('SELECT 1 AS x FROM bartenders WHERE active = 1');
  const PIN_MIN = 6;
  // pin_len is learned at creation, at a PIN change and at every successful sign-in; 0 = not known yet, counted as weak
  const bartenderOut = (b) => ({ id: b.id, name: b.name, active: !!b.active, weakPin: b.pin_len < PIN_MIN });
  // the PIN that existed before 0.5 becomes the bartender "Bartender"
  if (setting('bar_pin') && !row('SELECT 1 AS x FROM bartenders')) {
    run('INSERT INTO bartenders (name, pin_hash, active, created_at) VALUES (?,?,1,?)', 'Bartender', setting('bar_pin'), Date.now());
    run("DELETE FROM settings WHERE key = 'bar_pin'");
  }
  // who is behind this request: a bartender's name, or "Admin"
  const who = (req) => { const id = barIdOf(req); const b = id ? row('SELECT name FROM bartenders WHERE id = ?', id) : null; return b ? b.name : 'Admin'; };

  route('POST', '/api/bar/login', PUBLIC, async ({ req, res, ip }) => {
    pinGate.check(ip);
    const body = await U.readJson(req);
    if (!pinSet()) throw U.httpError(403, 'no_pin');
    const b = bartenderByPin(body.pin);
    if (!b) { pinGate.record(ip); audit(db, 'anonymous', ip, 'bar_login_failed'); throw U.httpError(401, 'wrong_pin'); }
    pinGate.reset(ip);
    run('UPDATE bartenders SET pin_len = ? WHERE id = ?', String(body.pin).length, b.id);
    audit(db, 'bar', ip, 'bar_login', { bartender: b.name });
    notifyEvent('bartender_login', { name: b.name });
    res.setHeader('Set-Cookie', auth.barCookieHeader(auth.issueBar(b.id), isHttps(req)));
    U.sendJson(res, 200, { ok: true, name: b.name });
  });
  // Unlocking with another bartender's PIN switches to that bartender, so drinks are counted on the right name.
  route('POST', '/api/bar/unlock', BAR, async ({ req, res, ip }) => {
    pinGate.check(ip);
    const body = await U.readJson(req);
    if (!pinSet()) { U.sendJson(res, 200, { ok: true }); return; }
    const b = bartenderByPin(body.pin);
    if (!b) { pinGate.record(ip); audit(db, 'bar', ip, 'bar_unlock_failed'); throw U.httpError(401, 'wrong_pin'); }
    pinGate.reset(ip);
    run('UPDATE bartenders SET pin_len = ? WHERE id = ?', String(body.pin).length, b.id);
    res.setHeader('Set-Cookie', auth.barCookieHeader(auth.issueBar(b.id), isHttps(req)));
    U.sendJson(res, 200, { ok: true, name: b.name });
  });

  const parsePin = (v) => { const pin = String(v ?? '').trim(); if (!/^\d{6,12}$/.test(pin)) throw U.httpError(400, 'invalid_pin'); return pin; };
  const pinFree = (pin, exceptId) => { if (rows('SELECT * FROM bartenders').some((b) => b.id !== exceptId && pinMatches(pin, b.pin_hash))) throw U.httpError(409, 'pin_in_use'); };
  route('GET', '/api/bartenders', ADMIN, ({ res }) => U.sendJson(res, 200, { bartenders: rows('SELECT * FROM bartenders ORDER BY name COLLATE NOCASE').map(bartenderOut) }));
  route('POST', '/api/bartenders', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req);
    const name = str(b.name, 30);
    if (!name) throw U.httpError(400, 'invalid_name');
    if (row('SELECT COUNT(*) AS n FROM bartenders').n >= MAX_BARTENDERS) throw U.httpError(400, 'too_many_bartenders');
    if (row('SELECT 1 AS x FROM bartenders WHERE name = ?', name)) throw U.httpError(409, 'name_in_use');
    const pin = parsePin(b.pin);
    pinFree(pin, 0);
    const id = run('INSERT INTO bartenders (name, pin_hash, active, created_at, pin_len) VALUES (?,?,1,?,?)', name, hashPin(pin), Date.now(), pin.length).lastInsertRowid;
    audit(db, 'admin', ip, 'bartender_created', { name });
    U.sendJson(res, 201, bartenderOut(row('SELECT * FROM bartenders WHERE id = ?', id)));
  });
  route('PUT', '/api/bartenders/:id', ADMIN, async ({ req, res, params, ip }) => {
    const cur = row('SELECT * FROM bartenders WHERE id = ?', Number(params.id));
    if (!cur) throw U.httpError(404, 'not_found');
    const b = await U.readJson(req);
    const name = b.name !== undefined ? str(b.name, 30) : cur.name;
    if (!name) throw U.httpError(400, 'invalid_name');
    if (row('SELECT 1 AS x FROM bartenders WHERE name = ? AND id != ?', name, cur.id)) throw U.httpError(409, 'name_in_use');
    let hash = cur.pin_hash; let pinLen = cur.pin_len;
    if (b.pin !== undefined && String(b.pin) !== '') { const pin = parsePin(b.pin); pinFree(pin, cur.id); hash = hashPin(pin); pinLen = pin.length; }
    const active = b.active !== undefined ? (b.active ? 1 : 0) : cur.active;
    run('UPDATE bartenders SET name = ?, pin_hash = ?, active = ?, pin_len = ? WHERE id = ?', name, hash, active, pinLen, cur.id);
    audit(db, 'admin', ip, 'bartender_updated', { name, active: !!active, pinChanged: hash !== cur.pin_hash });
    U.sendJson(res, 200, bartenderOut(row('SELECT * FROM bartenders WHERE id = ?', cur.id)));
  });
  route('DELETE', '/api/bartenders/:id', ADMIN, ({ res, params, ip }) => {
    const cur = row('SELECT * FROM bartenders WHERE id = ?', Number(params.id));
    if (!cur) throw U.httpError(404, 'not_found');
    run('DELETE FROM bartenders WHERE id = ?', cur.id);
    audit(db, 'admin', ip, 'bartender_deleted', { name: cur.name });
    U.sendJson(res, 200, { ok: true });
  });

  // ------------------------------------------------------------ settings
  const settingsOut = () => ({
    lockMinutes: Number(setting('lock_minutes') ?? 5),
    sonosHost: setting('sonos_host') || '',
    sonosMaxVolume: Number(setting('sonos_max_volume') || 70),
    pinSet: pinSet(),
    require2fa: cfg.require2fa,
    cfAccess: !!(cfg.cfAccessTeam && cfg.cfAccessAud),
    ordersEnabled: setting('orders_enabled') === '1',
    requireTable: setting('orders_require_table') === '1',
    qrUrl: setting('qr_url') || '',
    retentionDays: cfg.retentionDays,
  });
  route('GET', '/api/settings', ADMIN, ({ res }) => U.sendJson(res, 200, settingsOut()));
  route('PUT', '/api/settings', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req);
    const cur = settingsOut();
    const has = (k) => b[k] !== undefined;
    const host = has('sonosHost') ? str(b.sonosHost, 80) : cur.sonosHost;
    if (host && !validHost(host)) throw U.httpError(400, 'invalid_sonos_host');
    let qr = has('qrUrl') ? str(b.qrUrl, 200).replace(/\/+$/, '') : cur.qrUrl;
    if (qr && !/^https?:\/\/[^\s/?#]+$/i.test(qr)) throw U.httpError(400, 'invalid_qr_url');
    setSetting('lock_minutes', String(Math.round(num(has('lockMinutes') ? b.lockMinutes : cur.lockMinutes, 0, 240, 5))));
    setSetting('sonos_host', host);
    setSetting('sonos_max_volume', String(Math.round(num(has('sonosMaxVolume') ? b.sonosMaxVolume : cur.sonosMaxVolume, 10, 100, 70))));
    setSetting('qr_url', qr);
    setSetting('orders_enabled', (has('ordersEnabled') ? b.ordersEnabled : cur.ordersEnabled) ? '1' : '0');
    setSetting('orders_require_table', (has('requireTable') ? b.requireTable : cur.requireTable) ? '1' : '0');
    audit(db, 'admin', ip, 'settings_updated');
    U.sendJson(res, 200, settingsOut());
  });
  // ------------------------------------------------------------ images
  route('PUT', '/api/drinks/:id/image', ADMIN, async ({ req, res, params, ip }) => {
    if (!row('SELECT id FROM drinks WHERE id = ?', params.id)) throw U.httpError(404, 'not_found');
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const buf = await U.readBody(req, MAX_IMAGE);
    if (!sniffOk(mime, buf)) throw U.httpError(400, 'invalid_image');
    run('INSERT INTO drink_images (drink_id, mime, data) VALUES (?,?,?) ON CONFLICT(drink_id) DO UPDATE SET mime = excluded.mime, data = excluded.data', params.id, mime, buf);
    run('UPDATE drinks SET image_v = image_v + 1, updated_at = ? WHERE id = ?', Date.now(), params.id);
    audit(db, 'admin', ip, 'drink_image_set', { id: params.id });
    U.sendJson(res, 200, drinkOut(row('SELECT * FROM drinks WHERE id = ?', params.id)));
  });
  route('DELETE', '/api/drinks/:id/image', ADMIN, ({ res, params, ip }) => {
    if (!row('SELECT id FROM drinks WHERE id = ?', params.id)) throw U.httpError(404, 'not_found');
    run('DELETE FROM drink_images WHERE drink_id = ?', params.id);
    run('UPDATE drinks SET image_v = 0 WHERE id = ?', params.id);
    audit(db, 'admin', ip, 'drink_image_removed', { id: params.id });
    U.sendJson(res, 200, drinkOut(row('SELECT * FROM drinks WHERE id = ?', params.id)));
  });
  route('GET', '/img/:id', PUBLIC, ({ res, params }) => {
    const img = row('SELECT mime, data FROM drink_images WHERE drink_id = ?', params.id);
    if (!img) throw U.httpError(404, 'not_found');
    res.writeHead(200, { 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=86400', 'Content-Length': img.data.length });
    res.end(Buffer.from(img.data));
  });

  // ------------------------------------------------------------ events and the guest menu
  const eventOut = (e) => ({ id: e.id, name: e.name, date: e.event_date, note: e.note, drinkIds: JSON.parse(e.drink_ids) });
  const activeEventId = () => { const id = Number(setting('active_event') || 0); return id && row('SELECT id FROM events WHERE id = ?', id) ? id : null; };
  const baseUrl = (req) => setting('qr_url') || cfg.publicUrl || `${isHttps(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;

  function parseEvent(b) {
    const name = str(b.name, 80);
    if (!name) throw U.httpError(400, 'invalid_name');
    const date = str(b.date, 10);
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw U.httpError(400, 'invalid_date');
    const ids = (Array.isArray(b.drinkIds) ? b.drinkIds : []).map((x) => String(x)).filter((id) => row('SELECT id FROM drinks WHERE id = ?', id)).slice(0, 300);
    return { name, date, note: str(b.note, 300), ids: [...new Set(ids)] };
  }
  route('GET', '/api/events', ADMIN, ({ req, res }) => {
    const events = rows('SELECT * FROM events ORDER BY event_date DESC, id DESC').map(eventOut);
    U.sendJson(res, 200, { events, active: activeEventId(), menuUrl: `${baseUrl(req)}/menu` });
  });
  route('POST', '/api/events', ADMIN, async ({ req, res, ip }) => {
    if (row('SELECT COUNT(*) AS n FROM events').n >= 200) throw U.httpError(400, 'too_many');
    const e = parseEvent(await U.readJson(req));
    const id = run('INSERT INTO events (name, event_date, note, drink_ids, created_at) VALUES (?,?,?,?,?)', e.name, e.date, e.note, JSON.stringify(e.ids), Date.now()).lastInsertRowid;
    audit(db, 'admin', ip, 'event_created', { id: Number(id), name: e.name });
    U.sendJson(res, 201, eventOut(row('SELECT * FROM events WHERE id = ?', id)));
  });
  route('PUT', '/api/events/active', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req);
    if (b.id === null || b.id === undefined || b.id === '') { run("DELETE FROM settings WHERE key = 'active_event'"); } else {
      if (!row('SELECT id FROM events WHERE id = ?', Number(b.id))) throw U.httpError(404, 'not_found');
      setSetting('active_event', String(Number(b.id)));
    }
    audit(db, 'admin', ip, 'event_activated', { id: b.id ?? null });
    U.sendJson(res, 200, { active: activeEventId() });
  });
  route('PUT', '/api/events/:id', ADMIN, async ({ req, res, params, ip }) => {
    if (!row('SELECT id FROM events WHERE id = ?', Number(params.id))) throw U.httpError(404, 'not_found');
    const e = parseEvent(await U.readJson(req));
    run('UPDATE events SET name = ?, event_date = ?, note = ?, drink_ids = ? WHERE id = ?', e.name, e.date, e.note, JSON.stringify(e.ids), Number(params.id));
    audit(db, 'admin', ip, 'event_updated', { id: Number(params.id), name: e.name });
    U.sendJson(res, 200, eventOut(row('SELECT * FROM events WHERE id = ?', Number(params.id))));
  });
  route('DELETE', '/api/events/:id', ADMIN, ({ res, params, ip }) => {
    const ev = row('SELECT id, name FROM events WHERE id = ?', Number(params.id));
    if (!ev) throw U.httpError(404, 'not_found');
    run('DELETE FROM events WHERE id = ?', ev.id);
    if (Number(setting('active_event') || 0) === ev.id) run("DELETE FROM settings WHERE key = 'active_event'");
    audit(db, 'admin', ip, 'event_deleted', { id: ev.id, name: ev.name });
    U.sendJson(res, 200, { ok: true });
  });

  // guest menu: read-only, no sign-in (QR code on the table). Shows ingredients but never the method or the stock.
  const menuLimiter = U.limiter(120, 60 * 1000);
  route('GET', '/menu', page('menu.html'), null);
  route('GET', '/api/menu', PUBLIC, ({ res, ip }) => {
    if (menuLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    menuLimiter.record(ip);
    const id = activeEventId();
    const ev = id ? eventOut(row('SELECT * FROM events WHERE id = ?', id)) : null;
    let drinks = listDrinks(true);
    if (ev && ev.drinkIds.length) drinks = drinks.filter((d) => ev.drinkIds.includes(d.id));
    const out = outKeys();
    U.sendJson(res, 200, {
      event: ev ? { name: ev.name, date: ev.date, note: ev.note } : null,
      agenda: schedule.agenda(),
      ordering: { enabled: ordersOn(), requireTable: tableMode(), tables: tableMode() ? tablesList() : [] },
      requests: requestsOn(),
      drinks: drinks.map((d) => ({ id: d.id, name: d.name, emoji: d.emoji, category: d.category, image: d.image, ingredients: d.ingredients, alcohol: d.alcohol, available: !stockKeys(d.ingredients).some((k) => out.has(k)) })),
    });
  });


  // ------------------------------------------------------------ Guest DJ: guests suggest a song, a bartender approves it
  const requestsOn = () => setting('requests_enabled') === '1';
  const requestLimiter = U.limiter(5, 10 * 60 * 1000);
  const REQ_STATUS = ['new', 'approved', 'rejected', 'played'];
  const requestOut = (r) => ({ id: r.id, ts: r.ts, name: r.name, text: r.text, status: r.status, by: r.by });
  const recentRequests = () => rows(`SELECT * FROM song_requests WHERE status IN ('new','approved') AND ts > ? ORDER BY id`, Date.now() - 6 * 3600 * 1000).map(requestOut);
  route('POST', '/api/requests', PUBLIC, async ({ req, res, ip }) => {
    if (!requestsOn()) throw U.httpError(403, 'requests_off');
    if (requestLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    const b = await U.readJson(req);
    const name = str(b.name, 30); const text = str(b.text, 80);
    if (!name || !text) throw U.httpError(400, 'invalid_name');
    if (row(`SELECT COUNT(*) AS n FROM song_requests WHERE status = 'new'`).n >= 50) throw U.httpError(503, 'too_many_orders');
    run('INSERT INTO song_requests (ts, name, text) VALUES (?,?,?)', Date.now(), name, text);
    publish('requests');
    requestLimiter.record(ip);
    U.sendJson(res, 201, { ok: true });
  });
  route('GET', '/api/requests', BAR, ({ res }) => U.sendJson(res, 200, { enabled: requestsOn(), requests: recentRequests() }));
  route('PUT', '/api/requests/config', ADMIN, async ({ req, res, ip, admin }) => {
    const b = await U.readJson(req);
    setSetting('requests_enabled', b.enabled ? '1' : '0');
    audit(db, actor(admin), ip, 'requests_config', { enabled: !!b.enabled });
    U.sendJson(res, 200, { enabled: requestsOn() });
  });
  route('PUT', '/api/requests/:id', BAR, async ({ req, res, params, admin }) => {
    const b = await U.readJson(req);
    const status = String(b.status || '');
    if (!REQ_STATUS.includes(status)) throw U.httpError(400, 'invalid_status');
    const r = row('SELECT id FROM song_requests WHERE id = ?', Number(params.id));
    if (!r) throw U.httpError(404, 'not_found');
    run('UPDATE song_requests SET status = ?, by = ? WHERE id = ?', status, who(req), r.id);
    publish('requests');
    U.sendJson(res, 200, { enabled: requestsOn(), requests: recentRequests() });
  });

  // ------------------------------------------------------------ tables and guest orders
  const ordersOn = () => setting('orders_enabled') === '1';
  const tableMode = () => setting('orders_require_table') === '1';
  const tablesList = () => rows('SELECT name FROM tables_list ORDER BY sort, id').map((r) => r.name);
  route('GET', '/api/tables', ADMIN, ({ res }) => U.sendJson(res, 200, { tables: tablesList() }));
  route('PUT', '/api/tables', ADMIN, async ({ req, res, ip }) => {
    const input = (await U.readJson(req)).tables;
    if (!Array.isArray(input) || input.length > 60) throw U.httpError(400, 'invalid_tables');
    const names = [...new Set(input.map((x) => str(x, 20)).filter(Boolean))];
    tx(() => { run('DELETE FROM tables_list'); names.forEach((n, i) => run('INSERT INTO tables_list (name, sort) VALUES (?, ?)', n, i)); });
    audit(db, 'admin', ip, 'tables_updated', { count: names.length });
    U.sendJson(res, 200, { tables: tablesList() });
  });

  const orderLimiter = U.limiter(10, 10 * 60 * 1000);
  const orderReadLimiter = U.limiter(300, 60 * 1000);
  const OPEN = ['new', 'preparing', 'ready'];
  const orderOut = (o) => ({ id: o.id, name: o.name, table: o.tbl, status: o.status, items: JSON.parse(o.items), createdAt: o.created_at, version: o.version, rejectReason: o.reject_reason || '', note: o.note || '', claimedBy: o.claimed_by || '' });
  const orderEvent = (id, by, from, to, note = '') => run('INSERT INTO order_events (order_id, ts, who, from_status, to_status, note) VALUES (?,?,?,?,?,?)', id, Date.now(), by, from, to, note);
  const openCount = () => row(`SELECT COUNT(*) AS n FROM orders WHERE status IN ('new','preparing','ready')`).n;

  route('POST', '/api/orders', PUBLIC, async ({ req, res, ip }) => {
    if (!ordersOn()) throw U.httpError(403, 'orders_off');
    if (orderLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    const b = await U.readJson(req);
    const name = str(b.name, 30);
    if (!name) throw U.httpError(400, 'invalid_name');
    let tbl = '';
    if (tableMode()) { tbl = str(b.table, 20); if (!tablesList().includes(tbl)) throw U.httpError(400, 'invalid_table'); }
    const wanted = Array.isArray(b.items) ? b.items.slice(0, 10) : [];
    const evId = activeEventId();
    const ev = evId ? eventOut(row('SELECT * FROM events WHERE id = ?', evId)) : null;
    const out = outKeys();
    const items = [];
    let total = 0;
    for (const w of wanted) {
      const d = row('SELECT id, name, ingredients FROM drinks WHERE id = ? AND active = 1', String((w && w.id) || ''));
      const qty = Math.round(num(w && w.qty, 1, 5, 1));
      if (!d || items.some((i) => i.id === d.id)) throw U.httpError(400, 'invalid_order');
      if (ev && ev.drinkIds.length && !ev.drinkIds.includes(d.id)) throw U.httpError(400, 'invalid_order');
      if (stockKeys(JSON.parse(d.ingredients)).some((k) => out.has(k))) throw U.httpError(409, 'drink_unavailable');
      items.push({ id: d.id, name: d.name, qty });
      total += qty;
    }
    if (!items.length || total > 15) throw U.httpError(400, 'invalid_order');
    const note = str(b.note, 100);
    const token = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    // the capacity check and the insert are one transaction
    const id = tx(() => {
      if (openCount() >= 100) throw U.httpError(503, 'too_many_orders');
      const newId = run('INSERT INTO orders (token, name, tbl, status, items, event_id, created_at, updated_at, note) VALUES (?,?,?,?,?,?,?,?,?)', token, name, tbl, 'new', JSON.stringify(items), evId, now, now, note).lastInsertRowid;
      orderEvent(Number(newId), 'guest', '', 'new');
      return newId;
    });
    orderLimiter.record(ip);
    publish('orders');
    notifyEvent('new_order', { name, n: total });
    U.sendJson(res, 201, { token, id: Number(id), status: 'new' });
  });
  route('GET', '/api/orders/:token', PUBLIC, ({ res, params, ip }) => {
    if (orderReadLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    orderReadLimiter.record(ip);
    const o = row('SELECT * FROM orders WHERE token = ?', params.token);
    if (!o) throw U.httpError(404, 'not_found');
    // a finished order's link stops working after 6 hours
    if (['done', 'cancelled'].includes(o.status) && Date.now() - o.updated_at > 6 * 3600 * 1000) throw U.httpError(404, 'not_found');
    const ahead = ['new', 'preparing'].includes(o.status) ? row(`SELECT COUNT(*) AS n FROM orders WHERE id < ? AND status IN ('new','preparing')`, o.id).n : 0;
    U.sendJson(res, 200, { ...orderOut(o), ahead });
  });
  route('POST', '/api/orders/:token/cancel', PUBLIC, ({ res, params, ip }) => {
    publish('orders');
    if (orderReadLimiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    orderReadLimiter.record(ip);
    const o = row('SELECT * FROM orders WHERE token = ?', params.token);
    if (!o) throw U.httpError(404, 'not_found');
    if (o.status !== 'new') throw U.httpError(409, 'order_in_progress');
    tx(() => { run("UPDATE orders SET status = 'cancelled', updated_at = ?, version = version + 1 WHERE id = ?", Date.now(), o.id); orderEvent(o.id, 'guest', o.status, 'cancelled', 'by guest'); });
    U.sendJson(res, 200, { status: 'cancelled' });
  });
  route('GET', '/api/orders', BAR, ({ res }) => {
    const list = rows(`SELECT * FROM orders WHERE status IN ('new','preparing','ready') ORDER BY id`).map(orderOut);
    U.sendJson(res, 200, { orders: list });
  });
  // "I'll make this one": first bartender wins; the same bartender again releases it; the admin can take over
  route('POST', '/api/orders/:id/claim', BAR, async ({ req, res, params, admin }) => {
    const o = row('SELECT * FROM orders WHERE id = ?', Number(params.id));
    if (!o || !['new', 'preparing'].includes(o.status)) throw U.httpError(404, 'not_found');
    const me = who(req);
    if (o.claimed_by && o.claimed_by !== me && !admin) throw U.httpError(409, 'already_claimed');
    const release = o.claimed_by === me;
    run('UPDATE orders SET claimed_by = ? WHERE id = ?', release ? '' : me, o.id);
    orderEvent(o.id, me, o.status, o.status, release ? 'released' : 'claimed');
    publish('orders');
    U.sendJson(res, 200, { orders: rows(`SELECT * FROM orders WHERE status IN ('new','preparing','ready') ORDER BY id`).map(orderOut), counters: counters() });
  });
  const NEXT = { new: ['preparing', 'ready', 'cancelled'], preparing: ['ready', 'cancelled'], ready: ['done', 'preparing'] };
  route('PUT', '/api/orders/:id', BAR, async ({ req, res, params }) => {
    const o = row('SELECT * FROM orders WHERE id = ?', Number(params.id));
    if (!o) throw U.httpError(404, 'not_found');
    const body = await U.readJson(req);
    const status = String(body.status || '');
    // another bartender may have changed the order since this screen loaded it: refuse the stale click
    if (body.version !== undefined && Number(body.version) !== o.version) throw U.httpError(409, 'stale_order');
    if (!(NEXT[o.status] || []).includes(status)) throw U.httpError(409, 'invalid_status');
    const by = who(req);
    const reason = status === 'cancelled' ? str(body.reason, 80) : '';
    tx(() => {
      run('UPDATE orders SET status = ?, updated_at = ?, bartender = ?, version = version + 1, reject_reason = ?, claimed_by = ? WHERE id = ?', status, Date.now(), status === 'cancelled' || status === 'preparing' ? o.bartender : by, reason, status === 'preparing' && !o.claimed_by ? by : o.claimed_by, o.id);
      orderEvent(o.id, by, o.status, status, reason);
      // a finished order counts as made drinks, once
      if (status === 'ready' && !o.poured) {
        for (const it of JSON.parse(o.items)) {
          const d = row('SELECT id, name FROM drinks WHERE id = ?', it.id);
          for (let i = 0; i < it.qty; i++) recordPour(it.id, d ? d.name : it.name, o.event_id, by);
        }
        run('UPDATE orders SET poured = 1 WHERE id = ?', o.id);
      }
    });
    publish('orders');
    if (status === 'ready') notifyEvent('order_ready', { name: o.name });
    U.sendJson(res, 200, { orders: rows(`SELECT * FROM orders WHERE status IN ('new','preparing','ready') ORDER BY id`).map(orderOut), counters: counters() });
  });
  // the history of one order: who changed it, when, from what to what
  route('GET', '/api/orders/:id/history', ADMIN, ({ res, params }) => U.sendJson(res, 200, { events: rows('SELECT ts, who, from_status AS "from", to_status AS "to", note FROM order_events WHERE order_id = ? ORDER BY id', Number(params.id)) }));

  // ------------------------------------------------------------ live updates: a stream that tells the open screens "something changed"
  // (the screens then fetch what they need, and still poll slowly as a fallback)
  const streams = new Set();
  const publish = (topic) => { for (const r of streams) { try { r.write(`event: change\ndata: ${topic}\n\n`); } catch { streams.delete(r); } } };
  const openStream = (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    if (streams.size >= 40) { res.end(); return; }
    streams.add(res);
    req.on('close', () => streams.delete(res));
  };
  const beat = setInterval(() => { for (const r of streams) { try { r.write(': beat\n\n'); } catch { streams.delete(r); } } }, 25000);
  route('GET', '/api/stream', BAR, ({ req, res }) => openStream(req, res));

  // ------------------------------------------------------------ inventory: millilitres per ingredient, deducted when a drink is made
  // Only ingredients the admin has given a quantity are tracked. At 0 the ingredient is marked "out" by itself, which hides
  // the drinks that need it; adding stock marks it "in" again.
  const syncOut = (key, ml) => { if (ml > 0) run('DELETE FROM stock_out WHERE key = ?', key); else run('INSERT INTO stock_out (key, since) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', key, Date.now()); };
  function usageOf(drinkId) {
    const d = row('SELECT ingredients FROM drinks WHERE id = ?', drinkId);
    const use = {};
    if (d) for (const p of JSON.parse(d.ingredients).map(parseIngredient)) if (!p.basic && p.ml) use[p.key] = (use[p.key] || 0) + p.ml;
    return use;
  }
  // records one made drink and takes its ingredients from the tracked stock; returns the pour's id
  function recordPour(drinkId, drinkName, eventId, by) {
    const used = {};
    for (const [key, ml] of Object.entries(usageOf(drinkId))) {
      const lv = row('SELECT ml FROM stock_levels WHERE key = ?', key);
      if (!lv) continue;
      const left = Math.max(0, lv.ml - ml);
      run('UPDATE stock_levels SET ml = ?, updated = ? WHERE key = ?', left, Date.now(), key);
      if (left <= 0) syncOut(key, 0);
      used[key] = ml;
    }
    return run('INSERT INTO pours (ts, drink_id, drink_name, event_id, bartender, used) VALUES (?,?,?,?,?,?)', Date.now(), drinkId, drinkName, eventId, by, JSON.stringify(used)).lastInsertRowid;
  }
  function returnStock(used) {
    let u = {}; try { u = JSON.parse(used || '{}'); } catch { /* none */ }
    for (const [key, ml] of Object.entries(u)) {
      const lv = row('SELECT ml FROM stock_levels WHERE key = ?', key);
      if (!lv) continue;
      run('UPDATE stock_levels SET ml = ?, updated = ? WHERE key = ?', lv.ml + ml, Date.now(), key);
      syncOut(key, lv.ml + ml);
    }
  }
  const inventoryList = () => {
    const out = outKeys();
    const lv = new Map(rows('SELECT * FROM stock_levels').map((r) => [r.key, r]));
    const uses = new Map();
    for (const d of listDrinks(true)) for (const p of d.ingredients.map(parseIngredient)) if (!p.basic) { const u = uses.get(p.key) || { n: 0, ml: 0 }; u.n++; u.ml += p.ml || 0; uses.set(p.key, u); }
    const keys = new Set([...lv.keys(), ...uses.keys(), ...out]);
    return [...keys].sort((a, b) => a.localeCompare(b, 'da')).map((key) => {
      const l = lv.get(key); const u = uses.get(key);
      return { key, tracked: !!l, ml: l ? Math.round(l.ml) : null, lowMl: l ? Math.round(l.low_ml) : 0, out: out.has(key), drinks: u ? u.n : 0, avgMl: u && u.n ? Math.round(u.ml / u.n) : 0 };
    });
  };
  route('GET', '/api/inventory', BAR, ({ res }) => U.sendJson(res, 200, { items: inventoryList() }));
  // Shopping list: what is out or below its warning level, plus how much each ingredient was used (per event or in total),
  // so the next event can be stocked from the last one.
  route('GET', '/api/shopping', ADMIN, ({ res, query }) => {
    const ev = query.get('event');
    const where = ev && ev !== 'all' ? 'WHERE event_id = ? AND used != \'\'' : 'WHERE used != \'\'';
    const used = {};
    for (const p of rows(`SELECT used FROM pours ${where}`, ...(ev && ev !== 'all' ? [Number(ev)] : []))) {
      let u = {}; try { u = JSON.parse(p.used); } catch { /* skip */ }
      for (const [k, ml] of Object.entries(u)) used[k] = (used[k] || 0) + ml;
    }
    const levels = new Map(rows('SELECT * FROM stock_levels').map((r) => [r.key, r]));
    const low = [...levels.values()].filter((l) => l.ml <= 0 || (l.low_ml > 0 && l.ml <= l.low_ml)).map((l) => ({ key: l.key, ml: Math.round(l.ml), lowMl: Math.round(l.low_ml), usedMl: Math.round(used[l.key] || 0) }));
    const usage = Object.entries(used).map(([key, ml]) => ({ key, usedMl: Math.round(ml), leftMl: levels.has(key) ? Math.round(levels.get(key).ml) : null })).sort((a, b) => b.usedMl - a.usedMl);
    const kegs = rows('SELECT * FROM kegs WHERE active = 1').map(kegOut).filter((k) => k.glassesTotal && k.glassesLeft / k.glassesTotal <= 0.1).map((k) => ({ name: k.name, glassesLeft: k.glassesLeft }));
    U.sendJson(res, 200, { low, usage, kegs });
  });
  // set ml (absolute) or add ml (restock), set the warning level, or stop tracking
  route('PUT', '/api/inventory', ADMIN, async ({ req, res, ip, admin }) => {
    const b = await U.readJson(req);
    const key = str(b.key, 80).toLowerCase();
    if (!key) throw U.httpError(400, 'invalid_name');
    tx(() => {
      if (b.track === false) { run('DELETE FROM stock_levels WHERE key = ?', key); return; }
      const cur = row('SELECT * FROM stock_levels WHERE key = ?', key);
      let ml = cur ? cur.ml : 0;
      if (b.ml !== undefined) ml = num(b.ml, 0, 1000000, 0);
      if (b.add !== undefined) ml += num(b.add, -1000000, 1000000, 0);
      ml = Math.max(0, ml);
      const low = b.lowMl !== undefined ? num(b.lowMl, 0, 1000000, 0) : (cur ? cur.low_ml : 0);
      run('INSERT INTO stock_levels (key, ml, low_ml, updated) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET ml = excluded.ml, low_ml = excluded.low_ml, updated = excluded.updated', key, ml, low, Date.now());
      syncOut(key, ml);
    });
    audit(db, actor(admin), ip, 'inventory_set', { key, ml: b.ml, add: b.add, lowMl: b.lowMl, track: b.track });
    U.sendJson(res, 200, { items: inventoryList() });
  });

  // ------------------------------------------------------------ stock ("what can I make?")
  const outKeys = () => new Set(rows('SELECT key FROM stock_out').map((r) => r.key));
  route('GET', '/api/stock', BAR, ({ res }) => {
    const out = outKeys();
    const all = new Set(out);
    for (const d of listDrinks(true)) for (const k of stockKeys(d.ingredients)) all.add(k);
    U.sendJson(res, 200, { items: [...all].sort((a, b) => a.localeCompare(b, 'da')).map((key) => ({ key, out: out.has(key) })) });
  });
  route('PUT', '/api/stock', BAR, async ({ req, res, ip, admin }) => {
    const b = await U.readJson(req);
    const key = str(b.key, 80).toLowerCase();
    if (!key) throw U.httpError(400, 'invalid_name');
    if (b.out) run('INSERT INTO stock_out (key, since) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', key, Date.now());
    else run('DELETE FROM stock_out WHERE key = ?', key);
    audit(db, actor(admin), ip, b.out ? 'stock_out' : 'stock_in', { key });
    U.sendJson(res, 200, { key, out: !!b.out });
  });

  // ------------------------------------------------------------ pour counter
  function counters() {
    const since = Number(setting('counter_since') || 0);
    const list = rows('SELECT drink_id AS id, COUNT(*) AS n FROM pours WHERE ts >= ? GROUP BY drink_id', since);
    const byDrink = Object.fromEntries(list.map((r) => [r.id, r.n]));
    return { total: list.reduce((s, r) => s + r.n, 0), byDrink, since };
  }
  route('POST', '/api/pours', BAR, async ({ req, res, admin, ip }) => {
    const b = await U.readJson(req);
    const d = row('SELECT id, name FROM drinks WHERE id = ?', String(b.drinkId || ''));
    if (!d) throw U.httpError(404, 'not_found');
    const n = Math.round(num(b.count, 1, 50, 1));
    // a drink the bar page saved while the Wi-Fi was down arrives later with its own time and a one-time key,
    // so a retry after a lost answer is never counted twice
    const nonce = /^[A-Za-z0-9_-]{8,40}$/.test(String(b.nonce || '')) ? String(b.nonce) : '';
    const at = Number(b.at);
    const when = Number.isFinite(at) && at < Date.now() + 60000 && at > Date.now() - 12 * 3600 * 1000 ? at : Date.now();
    if (nonce && row('SELECT 1 AS x FROM pours WHERE nonce = ?', nonce)) return U.sendJson(res, 200, { ...counters(), duplicate: true });
    tx(() => { for (let i = 0; i < n; i++) { const id = recordPour(d.id, d.name, activeEventId(), who(req)); run('UPDATE pours SET ts = ?, nonce = ? WHERE id = ?', when, i === 0 ? nonce : '', id); } });
    U.sendJson(res, 200, counters());
  });
  // A bartender can undo only their own latest drink; an admin can undo anybody's. Every correction is kept with the reason.
  route('POST', '/api/pours/undo', BAR, async ({ req, res, ip, admin }) => {
    const body = await U.readJson(req).catch(() => ({}));
    const me = who(req);
    const last = admin
      ? row('SELECT * FROM pours WHERE ts > ? ORDER BY id DESC LIMIT 1', Date.now() - 15 * 60 * 1000)
      : row('SELECT * FROM pours WHERE ts > ? AND bartender = ? ORDER BY id DESC LIMIT 1', Date.now() - 15 * 60 * 1000, me);
    if (!last) throw U.httpError(404, 'nothing_to_undo');
    tx(() => {
      run('INSERT INTO pour_corrections (ts, who, drink_id, drink_name, pour_ts, pour_by, reason) VALUES (?,?,?,?,?,?,?)', Date.now(), me, last.drink_id, last.drink_name, last.ts, last.bartender || '', str(body && body.reason, 80));
      returnStock(last.used);
      run('DELETE FROM pours WHERE id = ?', last.id);
    });
    audit(db, actor(admin), ip, 'pour_undone', { drink: last.drink_name, by: last.bartender || '', correctedBy: me });
    U.sendJson(res, 200, counters());
  });
  route('POST', '/api/pours/reset', BAR, ({ res, ip, admin }) => {
    setSetting('counter_since', String(Date.now()));
    audit(db, actor(admin), ip, 'counter_reset');
    U.sendJson(res, 200, counters());
  });
  // CSV for Excel: one line per drink made (semicolon-separated, UTF-8 with BOM so Excel reads æøå)
  route('GET', '/api/stats/export.csv', ADMIN, ({ res, query }) => {
    const ev = query.get('event');
    const where = ev && ev !== 'all' ? 'WHERE p.event_id = ?' : '';
    const list = rows(`SELECT p.ts, p.drink_name, p.bartender, e.name AS event FROM pours p LEFT JOIN events e ON e.id = p.event_id ${where} ORDER BY p.ts`, ...(where ? [Number(ev)] : []));
    const q = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };   // no spreadsheet formulas from names
    const cell = (v) => `"${q(v).replace(/"/g, '""')}"`;
    const pad = (n) => String(n).padStart(2, '0');
    const when = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const csv = `\uFEFFTid;Drink;Bartender;Event\r\n${list.map((r) => [when(r.ts), r.drink_name, r.bartender || '', r.event || ''].map(cell).join(';')).join('\r\n')}\r\n`;
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="partyhub-drinks.csv"', 'Cache-Control': 'no-store' });
    res.end(csv);
  });
  route('GET', '/api/stats', ADMIN, ({ res, query }) => {
    const ev = query.get('event');
    const where = ev && ev !== 'all' ? 'WHERE event_id = ?' : '';
    const args = where ? [Number(ev)] : [];
    const byId = new Map(listDrinks(false).map((d) => [d.id, d]));
    const list = rows(`SELECT drink_id AS id, drink_name AS name, COUNT(*) AS n FROM pours ${where} GROUP BY drink_id ORDER BY n DESC`, ...args);
    let units = 0;
    const byDrink = list.map((r) => {
      const u = (byId.get(r.id) && byId.get(r.id).alcohol ? byId.get(r.id).alcohol.units : 0) * r.n;
      units += u;
      return { id: r.id, name: r.name, count: r.n, units: Math.round(u * 10) / 10 };
    });
    const byBartender = rows(`SELECT bartender AS name, COUNT(*) AS n FROM pours ${where} GROUP BY bartender ORDER BY n DESC`, ...args).map((r) => ({ name: r.name || '–', count: r.n }));
    const catOf = new Map(listDrinks(false).map((d) => [d.id, d.category]));
    const catCount = new Map();
    for (const r of list) { const c = catOf.get(r.id) || '–'; catCount.set(c, (catCount.get(c) || 0) + r.n); }
    const byCategory = [...catCount].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
    const hourly = rows(`SELECT CAST(strftime('%H', ts / 1000, 'unixepoch', 'localtime') AS INTEGER) AS h, COUNT(*) AS n FROM pours ${where} GROUP BY h ORDER BY h`, ...args);
    const byHour = hourly.map((r) => ({ hour: r.h, count: r.n }));
    // drinks per bartender per hour: the hours between a bartender's first and last drink (at least one hour)
    const span = rows(`SELECT bartender AS name, COUNT(*) AS n, MIN(ts) AS a, MAX(ts) AS b FROM pours ${where} GROUP BY bartender`, ...args);
    const perHour = span.map((r) => ({ name: r.name || '–', count: r.n, hours: Math.round(Math.max(1, (r.b - r.a) / 3600000) * 10) / 10, perHour: Math.round((r.n / Math.max(1, (r.b - r.a) / 3600000)) * 10) / 10 }));
    const waits = rows(`SELECT o.created_at AS c, e.ts AS r FROM orders o JOIN order_events e ON e.order_id = o.id AND e.to_status = 'ready' ${where ? 'WHERE o.event_id = ?' : ''}`, ...args);
    const avgWaitMin = waits.length ? Math.round((waits.reduce((s, w) => s + (w.r - w.c), 0) / waits.length / 60000) * 10) / 10 : null;
    const corrections = row(`SELECT COUNT(*) AS n FROM pour_corrections`).n;
    U.sendJson(res, 200, { total: list.reduce((s, r) => s + r.n, 0), units: Math.round(units * 10) / 10, byDrink, byBartender, byCategory, byHour, perHour, avgWaitMin, corrections });
  });

  // ------------------------------------------------------------ kegs (draught beer)
  const kegOut = (k) => {
    const total = Math.floor((k.volume_l * 100) / k.glass_cl);
    return { id: k.id, name: k.name, volumeL: k.volume_l, glassCl: k.glass_cl, poured: k.poured, glassesTotal: total, glassesLeft: Math.max(0, total - k.poured), tappedAt: k.tapped_at, rinsedAt: k.rinsed_at, active: !!k.active };
  };
  function parseKeg(b) {
    const name = str(b.name, 40);
    if (!name) throw U.httpError(400, 'invalid_name');
    return { name, volume: num(b.volumeL, 1, 200, 20), glass: num(b.glassCl, 5, 100, 40), active: b.active === false ? 0 : 1 };
  }
  route('GET', '/api/kegs', ADMIN, ({ res }) => U.sendJson(res, 200, { kegs: rows('SELECT * FROM kegs ORDER BY id').map(kegOut) }));
  route('POST', '/api/kegs', ADMIN, async ({ req, res, ip }) => {
    if (row('SELECT COUNT(*) AS n FROM kegs').n >= MAX_KEGS) throw U.httpError(400, 'too_many_kegs');
    const k = parseKeg(await U.readJson(req));
    const id = run('INSERT INTO kegs (name, volume_l, glass_cl, active, created_at) VALUES (?,?,?,?,?)', k.name, k.volume, k.glass, k.active, Date.now()).lastInsertRowid;
    audit(db, 'admin', ip, 'keg_created', { name: k.name });
    U.sendJson(res, 201, kegOut(row('SELECT * FROM kegs WHERE id = ?', id)));
  });
  route('PUT', '/api/kegs/:id', ADMIN, async ({ req, res, params, ip }) => {
    if (!row('SELECT id FROM kegs WHERE id = ?', Number(params.id))) throw U.httpError(404, 'not_found');
    const k = parseKeg(await U.readJson(req));
    run('UPDATE kegs SET name = ?, volume_l = ?, glass_cl = ?, active = ? WHERE id = ?', k.name, k.volume, k.glass, k.active, Number(params.id));
    audit(db, 'admin', ip, 'keg_updated', { name: k.name });
    U.sendJson(res, 200, kegOut(row('SELECT * FROM kegs WHERE id = ?', Number(params.id))));
  });
  route('DELETE', '/api/kegs/:id', ADMIN, ({ res, params, ip }) => {
    const k = row('SELECT id, name FROM kegs WHERE id = ?', Number(params.id));
    if (!k) throw U.httpError(404, 'not_found');
    run('DELETE FROM kegs WHERE id = ?', k.id);
    audit(db, 'admin', ip, 'keg_deleted', { name: k.name });
    U.sendJson(res, 200, { ok: true });
  });
  route('POST', '/api/kegs/:id/pour', BAR, async ({ req, res, params }) => {
    const k = row('SELECT * FROM kegs WHERE id = ?', Number(params.id));
    if (!k) throw U.httpError(404, 'not_found');
    const delta = (await U.readJson(req)).delta === -1 ? -1 : 1;
    run('UPDATE kegs SET poured = MAX(0, poured + ?), tapped_at = COALESCE(tapped_at, ?) WHERE id = ?', delta, Date.now(), k.id);
    U.sendJson(res, 200, kegOut(row('SELECT * FROM kegs WHERE id = ?', k.id)));
  });
  route('POST', '/api/kegs/:id/action', BAR, async ({ req, res, params, ip, admin }) => {
    const k = row('SELECT * FROM kegs WHERE id = ?', Number(params.id));
    if (!k) throw U.httpError(404, 'not_found');
    const a = (await U.readJson(req)).action;
    if (a === 'new') run('UPDATE kegs SET poured = 0, tapped_at = ?, rinsed_at = NULL WHERE id = ?', Date.now(), k.id);
    else if (a === 'rinse') run('UPDATE kegs SET rinsed_at = ? WHERE id = ?', Date.now(), k.id);
    else throw U.httpError(400, 'invalid_action');
    audit(db, actor(admin), ip, `keg_${a}`, { name: k.name });
    U.sendJson(res, 200, kegOut(row('SELECT * FROM kegs WHERE id = ?', k.id)));
  });

  // ------------------------------------------------------------ link status (green/red dot)
  let statusCache = { at: 0, list: [] };
  async function probe(url) {
    try { await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(1500) }); return true; } catch { return false; }
  }
  route('GET', '/api/bar/status', BAR, async ({ res }) => {
    if (Date.now() - statusCache.at > 15000) {
      const links = listLinks();
      statusCache = { at: Date.now(), list: await Promise.all(links.map(async (l) => ({ label: l.label, up: await probe(l.url) }))) };
    }
    U.sendJson(res, 200, { links: statusCache.list });
  });

  // ------------------------------------------------------------ music (Sonos over the local network)
  const sonosOf = () => { const host = setting('sonos_host'); return host ? new Sonos({ host, port: cfg.sonosPort || 1400 }) : null; };
  const maxVolume = () => Number(setting('sonos_max_volume') || 70);
  const favId = (uri) => crypto.createHash('sha1').update(uri).digest('hex').slice(0, 10);
  let favCache = { at: 0, host: '', list: [] };
  async function favorites(sonos, fresh) {
    if (!fresh && favCache.host === sonos.host && Date.now() - favCache.at < 30000) return favCache.list;
    const list = (await sonos.favorites()).map((f) => ({ ...f, id: favId(f.uri) }));
    favCache = { at: Date.now(), host: sonos.host, list };
    return list;
  }
  async function viaSonos(fn) {
    const sonos = sonosOf();
    if (!sonos) throw U.httpError(409, 'sonos_not_configured');
    try { return await fn(sonos); } catch (e) {
      if (e instanceof SonosError) throw U.httpError(502, e.message);
      if (e && e.status) throw e;
      throw U.httpError(502, 'sonos_unreachable');
    }
  }
  route('GET', '/api/music', BAR, async ({ res }) => {
    const sonos = sonosOf();
    if (!sonos) return U.sendJson(res, 200, { configured: false });
    try {
      const [status, favs] = await Promise.all([sonos.status(), favorites(sonos, true)]);
      U.sendJson(res, 200, { configured: true, reachable: true, status, maxVolume: maxVolume(), favorites: favs.map((f) => ({ id: f.id, title: f.title })) });
    } catch {
      U.sendJson(res, 200, { configured: true, reachable: false });
    }
  });
  route('GET', '/api/music/status', BAR, async ({ res }) => U.sendJson(res, 200, { status: await viaSonos((s) => s.status()) }));
  route('POST', '/api/music/play', BAR, async ({ req, res }) => {
    const id = String((await U.readJson(req)).id || '');
    await viaSonos(async (s) => {
      const fav = (await favorites(s)).find((f) => f.id === id);
      if (!fav) throw U.httpError(404, 'favorite_not_found');
      await s.playFavorite(fav);
    });
    U.sendJson(res, 200, { ok: true });
  });
  route('POST', '/api/music/control', BAR, async ({ req, res }) => {
    const action = String((await U.readJson(req)).action || '');
    await viaSonos((s) => s.transport(action).catch((e) => { throw e.message === 'invalid_action' ? U.httpError(400, 'invalid_action') : e; }));
    U.sendJson(res, 200, { ok: true });
  });
  route('POST', '/api/music/volume', BAR, async ({ req, res }) => {
    const v = Math.min(maxVolume(), num((await U.readJson(req)).volume, 0, 100, 0));
    const set = await viaSonos((s) => s.setVolume(v));
    U.sendJson(res, 200, { volume: set });
  });
  route('POST', '/api/music/test', ADMIN, async ({ req, res }) => {
    const host = str((await U.readJson(req)).host, 80);
    if (!validHost(host)) throw U.httpError(400, 'invalid_sonos_host');
    try { U.sendJson(res, 200, { status: await new Sonos({ host, port: cfg.sonosPort || 1400 }).status() }); } catch (e) {
      throw U.httpError(502, e instanceof SonosError ? e.message : 'sonos_unreachable');
    }
  });

  // scenes: a favorite and a volume in one tap (lights can join later)
  const sceneOut = (s) => ({ id: s.id, name: s.name, emoji: s.emoji, favorite: s.favorite, volume: s.volume });
  route('GET', '/api/scenes', BAR, ({ res }) => U.sendJson(res, 200, { scenes: rows('SELECT * FROM scenes ORDER BY sort, id').map(sceneOut) }));
  route('PUT', '/api/scenes', ADMIN, async ({ req, res, ip }) => {
    const input = (await U.readJson(req)).scenes;
    if (!Array.isArray(input) || input.length > 12) throw U.httpError(400, 'invalid_scene');
    const scenes = input.map((s) => {
      const name = str(s && s.name, 40);
      if (!name) throw U.httpError(400, 'invalid_scene');
      const vol = s.volume === null || s.volume === '' || s.volume === undefined ? null : Math.round(num(s.volume, 0, 100, 0));
      return { name, emoji: str(s.emoji, 8) || '🎵', favorite: str(s.favorite, 120), volume: vol };
    });
    tx(() => { run('DELETE FROM scenes'); scenes.forEach((s, i) => run('INSERT INTO scenes (name, emoji, favorite, volume, sort) VALUES (?,?,?,?,?)', s.name, s.emoji, s.favorite, s.volume, i)); });
    audit(db, 'admin', ip, 'scenes_updated', { count: scenes.length });
    U.sendJson(res, 200, { scenes: rows('SELECT * FROM scenes ORDER BY sort, id').map(sceneOut) });
  });
  route('POST', '/api/scenes/:id/activate', BAR, async ({ res, params, ip, admin }) => {
    const sc = row('SELECT * FROM scenes WHERE id = ?', Number(params.id));
    if (!sc) throw U.httpError(404, 'not_found');
    await viaSonos(async (s) => {
      if (sc.favorite) {
        const fav = (await favorites(s)).find((f) => f.title.toLowerCase() === sc.favorite.toLowerCase());
        if (!fav) throw U.httpError(404, 'favorite_not_found');
        await s.playFavorite(fav);
      }
      if (sc.volume !== null) await s.setVolume(Math.min(maxVolume(), sc.volume));
    });
    audit(db, actor(admin), ip, 'scene_activated', { name: sc.name });
    U.sendJson(res, 200, { ok: true });
  });

  // ------------------------------------------------------------ bar data (everything the bar view needs in one call)
  route('GET', '/api/bar', BAR, ({ req, res }) => {
    const out = outKeys();
    const drinks = listDrinks(true).map((d) => ({ ...d, missing: stockKeys(d.ingredients).filter((k) => out.has(k)) }));
    const id = activeEventId();
    const ev = id ? eventOut(row('SELECT * FROM events WHERE id = ?', id)) : null;
    U.sendJson(res, 200, {
      drinks, links: listLinks(),
      event: ev, counters: counters(),
      kegs: rows('SELECT * FROM kegs WHERE active = 1 ORDER BY id').map(kegOut),
      scenes: rows('SELECT * FROM scenes ORDER BY sort, id').map(sceneOut),
      lockMinutes: pinSet() ? Number(setting('lock_minutes') ?? 5) : 0,
      musicConfigured: !!setting('sonos_host'),
      ordering: ordersOn(),
      requestsOn: requestsOn(),
      agenda: schedule.agenda(),
      onlineSearch: !!cfg.cocktailApi,
      bartender: who(req),
    });
  });

  // ------------------------------------------------------------ export / import
  route('GET', '/api/export', ADMIN, ({ res, ip }) => {
    const drinks = rows('SELECT * FROM drinks ORDER BY category COLLATE NOCASE, name COLLATE NOCASE').map((d) => {
      const img = row('SELECT mime, data FROM drink_images WHERE drink_id = ?', d.id);
      const o = drinkOut(d);
      return { id: o.id, name: o.name, emoji: o.emoji, category: o.category, glass: o.glass, garnish: o.garnish, ingredients: o.ingredients, steps: o.steps, note: o.note, active: o.active,
        image: img ? { mime: img.mime, data: Buffer.from(img.data).toString('base64') } : null };
    });
    const data = {
      format: 'partyhub-export', version: cfg.version, exportedAt: new Date().toISOString(), drinks,
      links: listLinks(),
      events: rows('SELECT * FROM events ORDER BY id').map(eventOut),
      kegs: rows('SELECT * FROM kegs ORDER BY id').map((k) => ({ name: k.name, volumeL: k.volume_l, glassCl: k.glass_cl, active: !!k.active })),
      scenes: rows('SELECT * FROM scenes ORDER BY sort, id').map(sceneOut),
      tables: tablesList(),
      settings: { lockMinutes: Number(setting('lock_minutes') ?? 5), sonosHost: setting('sonos_host') || '', sonosMaxVolume: maxVolume(), ordersEnabled: ordersOn(), requireTable: tableMode(), qrUrl: setting('qr_url') || '' },
    };
    audit(db, 'admin', ip, 'export', { drinks: drinks.length });
    const body = JSON.stringify(data, null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="partyhub-export-${new Date().toISOString().slice(0, 10)}.json"`,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });

  route('POST', '/api/import', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req, 30 * 1024 * 1024);
    if (b.format !== 'partyhub-export' || !Array.isArray(b.drinks)) throw U.httpError(400, 'invalid_import');
    if (b.drinks.length > 500) throw U.httpError(400, 'too_many');
    // validate everything first, then replace in one transaction
    const seen = new Set();
    const drinks = b.drinks.map((raw) => {
      const d = parseDrinkInput(raw);
      let id = String(raw.id || '');
      if (!/^[a-z0-9æøå-]{1,60}$/.test(id) || seen.has(id)) id = null;
      let image = null;
      if (raw.image && raw.image.data) {
        const buf = Buffer.from(String(raw.image.data), 'base64');
        if (!sniffOk(raw.image.mime, buf) || buf.length > MAX_IMAGE) throw U.httpError(400, 'invalid_image');
        image = { mime: raw.image.mime, buf };
      }
      if (id) seen.add(id);
      return { ...d, id, image };
    });
    const links = parseLinks(b.links || []);
    const events = (Array.isArray(b.events) ? b.events : []).slice(0, 200).map((e) => {
      const name = str(e && e.name, 80);
      if (!name) throw U.httpError(400, 'invalid_name');
      const date = str(e.date, 10);
      return { name, date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '', note: str(e.note, 300), ids: (Array.isArray(e.drinkIds) ? e.drinkIds : []).map(String).slice(0, 300) };
    });
    const kegs = (Array.isArray(b.kegs) ? b.kegs : []).slice(0, MAX_KEGS).map((k) => parseKeg(k || {}));
    const scenes = (Array.isArray(b.scenes) ? b.scenes : []).slice(0, 12).map((s) => {
      const name = str(s && s.name, 40);
      if (!name) throw U.httpError(400, 'invalid_scene');
      return { name, emoji: str(s.emoji, 8) || '🎵', favorite: str(s.favorite, 120), volume: s.volume === null || s.volume === undefined ? null : Math.round(num(s.volume, 0, 100, 0)) };
    });
    const tableNames = [...new Set((Array.isArray(b.tables) ? b.tables : []).slice(0, 60).map((x) => str(x, 20)).filter(Boolean))];
    const st = b.settings || {};
    if (st.qrUrl && !/^https?:\/\/[^\s/?#]+$/i.test(String(st.qrUrl))) throw U.httpError(400, 'invalid_qr_url');
    if (st.sonosHost && !validHost(String(st.sonosHost))) throw U.httpError(400, 'invalid_sonos_host');

    tx(() => {
      for (const t of ['drink_images', 'drinks', 'links', 'events', 'kegs', 'scenes', 'stock_out', 'tables_list']) run(`DELETE FROM ${t}`);
      tableNames.forEach((n, i) => run('INSERT INTO tables_list (name, sort) VALUES (?, ?)', n, i));
      run("DELETE FROM settings WHERE key = 'active_event'");
      const now = Date.now();
      const ids = new Set();
      for (const d of drinks) {
        let id = d.id;
        if (!id) { id = newDrinkId(d.name); }
        ids.add(id);
        run('INSERT INTO drinks (id, name, emoji, category, glass, garnish, ingredients, steps, note, active, created_at, updated_at, image_v) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id, d.name, d.emoji, d.category, d.glass, d.garnish, JSON.stringify(d.ingredients), JSON.stringify(d.steps), d.note, d.active, now, now, d.image ? 1 : 0);
        if (d.image) run('INSERT INTO drink_images (drink_id, mime, data) VALUES (?,?,?)', id, d.image.mime, d.image.buf);
      }
      links.forEach((l, i) => run('INSERT INTO links (label, icon, url, sort) VALUES (?,?,?,?)', l.label, l.icon, l.url, i));
      for (const e of events) run('INSERT INTO events (name, event_date, note, drink_ids, created_at) VALUES (?,?,?,?,?)', e.name, e.date, e.note, JSON.stringify(e.ids.filter((x) => ids.has(x))), now);
      for (const k of kegs) run('INSERT INTO kegs (name, volume_l, glass_cl, active, created_at) VALUES (?,?,?,?,?)', k.name, k.volume, k.glass, k.active, now);
      scenes.forEach((s, i) => run('INSERT INTO scenes (name, emoji, favorite, volume, sort) VALUES (?,?,?,?,?)', s.name, s.emoji, s.favorite, s.volume, i));
      if (b.settings) {
        setSetting('lock_minutes', String(Math.round(num(st.lockMinutes, 0, 240, 5))));
        setSetting('sonos_host', st.sonosHost ? String(st.sonosHost) : '');
        setSetting('sonos_max_volume', String(Math.round(num(st.sonosMaxVolume, 10, 100, 70))));
        setSetting('qr_url', st.qrUrl ? String(st.qrUrl).replace(/\/+$/, '') : '');
        setSetting('orders_enabled', st.ordersEnabled ? '1' : '0');
        setSetting('orders_require_table', st.requireTable ? '1' : '0');
      }
    });
    favCache = { at: 0, host: '', list: [] };
    audit(db, 'admin', ip, 'import', { drinks: drinks.length, events: events.length });
    U.sendJson(res, 200, { ok: true, drinks: drinks.length, events: events.length, kegs: kegs.length, scenes: scenes.length });
  });

  // ------------------------------------------------------------ automatic backups (a consistent copy of the database)
  const backupDir = path.join(cfg.dataDir, 'backups');
  const BACKUP_RE = /^partyhub-\d{4}-\d{2}-\d{2}\.db$/;
  const SAFETY_RE = /^before-restore-\d{8}-\d{9}\.db$/;
  const fileInfo = (name) => { const st = fs.statSync(path.join(backupDir, name)); return { name, size: st.size, at: st.mtimeMs, safety: SAFETY_RE.test(name) }; };
  const listBackups = () => {
    try {
      const all = fs.readdirSync(backupDir).filter((f) => BACKUP_RE.test(f) || SAFETY_RE.test(f)).map(fileInfo);
      return all.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
    } catch { return []; }
  };
  const dailyBackups = () => listBackups().filter((b) => !b.safety);
  function backupNow() {
    fs.mkdirSync(backupDir, { recursive: true });
    const name = `partyhub-${new Date().toISOString().slice(0, 10)}.db`;
    const file = path.join(backupDir, name);
    fs.rmSync(file, { force: true });
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    for (const old of dailyBackups().slice(cfg.backupKeep)) fs.rmSync(path.join(backupDir, old.name), { force: true });
    pushBackup(name);
    return name;
  }
  // Off-site copy: PUT the file to BACKUP_PUSH_URL (the result is kept in a setting and shown on the Backup tab).
  let pushing = null;
  async function pushBackup(name) {
    if (!cfg.backupPushUrl) return { ok: false, skipped: true };
    const record = (r) => setSetting('backup_push_last', JSON.stringify({ at: Date.now(), name, ...r }));
    pushing = (async () => {
      try {
        const headers = { 'Content-Type': 'application/octet-stream' };
        if (cfg.backupPushUser) headers.Authorization = `Basic ${Buffer.from(`${cfg.backupPushUser}:${cfg.backupPushPass}`).toString('base64')}`;
        const r = await fetch(`${cfg.backupPushUrl}/${encodeURIComponent(name)}`, { method: 'PUT', headers, body: fs.readFileSync(path.join(backupDir, name)), signal: AbortSignal.timeout(60000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        record({ ok: true });
        return { ok: true };
      } catch (e) {
        record({ ok: false, error: String(e.message).slice(0, 120) });
        notifyEvent('backup_push_failed');
        return { ok: false, error: e.message };
      }
    })();
    return pushing;
  }
  const pushStatus = () => { let last = null; try { last = JSON.parse(setting('backup_push_last') || 'null'); } catch { /* none */ } return { configured: !!cfg.backupPushUrl, last }; };
  const dailyBackup = () => {
    try {
      const today = `partyhub-${new Date().toISOString().slice(0, 10)}.db`;
      if (!listBackups().some((b) => b.name === today)) { backupNow(); audit(db, 'system', null, 'backup_auto'); }
    } catch (e) { console.error('[backup]', e.message); }
  };
  dailyBackup();
  const backupTimer = setInterval(dailyBackup, 6 * 3600 * 1000);
  backupTimer.unref();
  route('POST', '/api/backups/push', ADMIN, async ({ res, ip }) => {
    if (!cfg.backupPushUrl) throw U.httpError(400, 'push_not_configured');
    const latest = dailyBackups()[0];
    if (!latest) throw U.httpError(404, 'not_found');
    const r = await pushBackup(latest.name);
    audit(db, 'admin', ip, 'backup_push', { ok: r.ok });
    if (!r.ok) throw U.httpError(502, 'push_failed');
    U.sendJson(res, 200, { push: pushStatus() });
  });
  const lastBackupAt = () => { const d = dailyBackups()[0]; return d ? d.at : 0; };
  route('GET', '/api/backups', ADMIN, ({ res }) => U.sendJson(res, 200, { backups: listBackups(), keep: cfg.backupKeep, push: pushStatus() }));
  route('POST', '/api/backups', ADMIN, ({ res, ip }) => {
    const name = backupNow();
    audit(db, 'admin', ip, 'backup_manual', { name });
    U.sendJson(res, 200, { name, backups: listBackups() });
  });
  route('GET', '/api/backups/:name', ADMIN, ({ res, params, ip }) => {
    if (!BACKUP_RE.test(params.name) && !SAFETY_RE.test(params.name)) throw U.httpError(404, 'not_found');
    const file = path.join(backupDir, params.name);
    if (!fs.existsSync(file)) throw U.httpError(404, 'not_found');
    const buf = fs.readFileSync(file);
    audit(db, 'admin', ip, 'backup_downloaded', { name: params.name });
    res.writeHead(200, { 'Content-Type': 'application/vnd.sqlite3', 'Content-Length': buf.length, 'Content-Disposition': `attachment; filename="${params.name}"`, 'Cache-Control': 'no-store' });
    res.end(buf);
  });

  // Restore: copy the data tables from a chosen database copy into the live database in one transaction.
  // The sign-in secrets (password two-factor), the audit log and the login history stay as they are now, so a restore cannot lock you out.
  // A copy from an older version works (columns that did not exist yet get their defaults); a copy from a newer version is refused.
  const RESTORE_TABLES = ['drink_images', 'drinks', 'links', 'events', 'pours', 'kegs', 'scenes', 'stock_out', 'orders', 'tables_list', 'bartenders', 'schedule', 'stock_levels', 'song_requests'];
  const q = (id) => `"${String(id).replace(/"/g, '""')}"`;
  route('POST', '/api/backups/:name/restore', ADMIN, async ({ req, res, params, ip }) => {
    if (!BACKUP_RE.test(params.name) && !SAFETY_RE.test(params.name)) throw U.httpError(404, 'not_found');
    const body = await U.readJson(req);
    if (body.confirm !== true) throw U.httpError(400, 'confirm_required');
    const file = path.join(backupDir, params.name);
    if (!fs.existsSync(file)) throw U.httpError(404, 'not_found');
    const d = new Date();
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const safety = `before-restore-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}${pad(d.getUTCMilliseconds(), 3)}.db`;
    const safetyFile = path.join(backupDir, safety);
    try { db.exec(`ATTACH DATABASE '${file.replace(/'/g, "''")}' AS bk`); } catch { throw U.httpError(400, 'backup_damaged'); }
    const counts = {};
    try {
      let chk;
      try { chk = db.prepare('PRAGMA bk.integrity_check').all(); } catch { throw U.httpError(400, 'backup_damaged'); }
      if (chk.length !== 1 || chk[0].integrity_check !== 'ok') throw U.httpError(400, 'backup_damaged');
      let bkVersion;
      try { bkVersion = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM bk.schema_migrations').get().v; } catch { throw U.httpError(400, 'backup_damaged'); }
      const myVersion = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM main.schema_migrations').get().v;
      if (bkVersion > myVersion) throw U.httpError(409, 'backup_newer');
      db.exec(`VACUUM INTO '${safetyFile.replace(/'/g, "''")}'`);   // the way back
      for (const old of listBackups().filter((b) => b.safety).slice(3)) fs.rmSync(path.join(backupDir, old.name), { force: true });
      const cols = (schema, t) => db.prepare(`PRAGMA ${schema}.table_info(${q(t)})`).all().map((c) => c.name);
      db.exec('PRAGMA foreign_keys = OFF');
      db.exec('BEGIN');
      try {
        for (const t of RESTORE_TABLES) {
          const theirs = cols('bk', t);
          if (!theirs.length) continue;
          const shared = cols('main', t).filter((c) => theirs.includes(c)).map(q).join(', ');
          db.exec(`DELETE FROM main.${q(t)}`);
          db.exec(`INSERT INTO main.${q(t)} (${shared}) SELECT ${shared} FROM bk.${q(t)}`);
          counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM main.${q(t)}`).get().n;
        }
        db.exec("DELETE FROM main.settings WHERE key NOT LIKE 'totp\\_%' ESCAPE '\\'");
        db.exec("INSERT INTO main.settings (key, value) SELECT key, value FROM bk.settings WHERE key NOT LIKE 'totp\\_%' ESCAPE '\\' AND key != 'bar_pin'");
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
      db.exec('DETACH DATABASE bk');
    }
    audit(db, 'admin', ip, 'backup_restored', { name: params.name, safetyCopy: safety });
    U.sendJson(res, 200, { ok: true, restored: params.name, safetyCopy: safety, counts, backups: listBackups() });
  });

  const schedule = registerSchedule({ route, ADMIN, db, row, rows, run, audit, U, str });

  const automation = registerAutomation({ route, ADMIN, db, setting, setSetting, audit, U, str, cfg, agenda: () => schedule.agenda() });
  const cocktails = registerCocktails({ route, BAR, U, cfg });

  const monitor = registerMonitor({
    route, ADMIN, BAR, db, row, rows, run, setting, setSetting, audit, U, cfg, str, listLinks, lastBackupAt,
    kegState: () => rows('SELECT * FROM kegs WHERE active = 1').map(kegOut),
  });
  eventHook = (k, p) => { monitor.notifyEvent(k, p); if (k === 'new_order') automation.fire('order_new', p); else if (k === 'order_ready') automation.fire('order_ready', p); else if (k === 'started') automation.fire('started', {}); };
  notifyEvent('started');

  const display = registerDisplay({
    route, ADMIN, PUBLIC, db, row, rows, run, setting, setSetting, audit, U, cfg, str, sonosOf, activeEventId, barIdOf,
    menuUrl: baseUrl, agenda: () => schedule.agenda(), openStream,
    approvedRequests: () => rows(`SELECT name, text FROM song_requests WHERE status = 'approved' AND ts > ? ORDER BY id LIMIT 8`, Date.now() - 6 * 3600 * 1000),
  });

  return { stop() { clearInterval(backupTimer); clearInterval(beat); for (const r of streams) { try { r.end(); } catch { /* gone */ } } streams.clear(); automation.stop(); cocktails.stop(); monitor.stop(); display.stop(); }, activeEventId, counters, lastBackupAt };
}

module.exports = { registerFeatures };
