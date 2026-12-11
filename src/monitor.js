'use strict';

// Monitoring and alarms: a check every minute of the things that ruin a party (karaoke and photobooth down, Sonos
// unreachable, no internet, disk nearly full, no recent backup, beer running out, orders nobody has looked at).
// An alarm opens when a check fails and closes when it is fine again. Open alarms show on the bar page and in admin;
// a new alarm can also be pushed to a phone with a webhook (ntfy.sh compatible).

const fs = require('node:fs');
const net = require('node:net');

const TEXT = {
  da: {
    link: ({ name }) => `${name} svarer ikke`,
    sonos: ({ host }) => `Sonos (${host}) kan ikke nås`,
    internet: () => 'Ingen internetforbindelse (musik fra internettet virker ikke)',
    disk: ({ freeMb }) => `Lidt plads tilbage på disken (${freeMb} MB)`,
    backup: ({ hours }) => `Ingen backup de seneste ${hours} timer`,
    keg: ({ name, left }) => (left === 0 ? `${name} er tom` : `${name} er snart tom (${left} glas)`),
    stock: ({ name, left }) => (left === 0 ? `${name} er sluppet op` : `${name} er ved at løbe tør (${left} cl tilbage)`),
    orders: ({ n, minutes }) => `${n} bestilling(er) har ventet over ${minutes} min`,
    resolved: 'Er OK igen',
    events: { new_order: ({ name, n }) => `Ny bestilling fra ${name} (${n} drinks)`, order_ready: ({ name }) => `Bestilling til ${name} er klar`, bartender_login: ({ name }) => `${name} er logget ind på baren`, started: () => 'PartyHub er startet', backup_push_failed: () => 'Backup kunne ikke sendes til ekstern placering' },
    test: 'Test fra PartyHub: alarmer virker.',
    title: 'PartyHub',
  },
  en: {
    link: ({ name }) => `${name} is not answering`,
    sonos: ({ host }) => `Sonos (${host}) is unreachable`,
    internet: () => 'No internet connection (streaming music will not work)',
    disk: ({ freeMb }) => `Little disk space left (${freeMb} MB)`,
    backup: ({ hours }) => `No backup in the last ${hours} hours`,
    keg: ({ name, left }) => (left === 0 ? `${name} is empty` : `${name} is nearly empty (${left} glasses)`),
    stock: ({ name, left }) => (left === 0 ? `${name} has run out` : `${name} is running low (${left} cl left)`),
    orders: ({ n, minutes }) => `${n} order(s) have waited over ${minutes} min`,
    resolved: 'OK again',
    events: { new_order: ({ name, n }) => `New order from ${name} (${n} drinks)`, order_ready: ({ name }) => `Order for ${name} is ready`, bartender_login: ({ name }) => `${name} signed in at the bar`, started: () => 'PartyHub has started', backup_push_failed: () => 'Backup could not be sent to the off-site location' },
    test: 'Test from PartyHub: alarms work.',
    title: 'PartyHub',
  },
};
const EVENT_KEYS = ['new_order', 'order_ready', 'bartender_login', 'started', 'backup_push_failed'];
const DEBOUNCE = { link: 2, sonos: 2, internet: 3 };   // checks in a row before the alarm opens (a blip is not an alarm)
const typeOf = (key) => key.split(':')[0];
const tcp = (host, port, ms = 2000) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: ms });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('timeout', () => { s.destroy(); resolve(false); });
  s.once('error', () => resolve(false));
});

function registerMonitor(ctx) {
  const { route, ADMIN, BAR, db, row, rows, run, setting, setSetting, audit, U, cfg, str, listLinks, kegState, lastBackupAt } = ctx;
  const lang = TEXT[cfg.defaultLang] ? cfg.defaultLang : 'en';
  const say = (type, params) => TEXT[lang][type](params || {});
  const fails = new Map();           // key -> consecutive failures
  let lastRun = 0;
  let running = null;

  const skipped = () => { try { return JSON.parse(setting('monitor_skip') || '[]'); } catch { return []; } };
  const internetUrl = () => (setting('monitor_internet_url') ?? 'https://www.cloudflare.com/cdn-cgi/trace');
  const alertOut = (a) => ({ id: a.id, key: a.key, type: typeOf(a.key), severity: a.severity, params: JSON.parse(a.params), message: say(typeOf(a.key), JSON.parse(a.params)), firstAt: a.first_at, lastAt: a.last_at, resolvedAt: a.resolved_at });

  async function collect() {
    const bad = new Map();   // key -> { severity, params }
    const add = (key, severity, params) => bad.set(key, { severity, params });
    const off = skipped();
    await Promise.all(listLinks().filter((l) => !off.includes(l.label)).map(async (l) => {
      let up = false;
      try { await fetch(l.url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2500) }); up = true; } catch { /* down */ }
      if (!up) add(`link:${l.label}`, 'critical', { name: l.label });
    }));
    const host = setting('sonos_host');
    if (host && !(await tcp(host, cfg.sonosPort || 1400))) add('sonos', 'critical', { host });
    const url = internetUrl();
    if (url) { try { await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(4000) }); } catch { add('internet', 'warning', {}); } }
    try {
      const st = fs.statfsSync(cfg.dataDir);
      const freeMb = Math.round((st.bavail * st.bsize) / 1048576);
      const pct = st.blocks ? st.bavail / st.blocks : 1;
      if (freeMb < (cfg.diskWarnMb ?? 500) || pct < 0.05) add('disk', freeMb < 100 ? 'critical' : 'warning', { freeMb });
    } catch { /* statfs not available */ }
    const lb = lastBackupAt();
    if (!lb || Date.now() - lb > 36 * 3600 * 1000) add('backup', 'warning', { hours: lb ? Math.round((Date.now() - lb) / 3600000) : 36 });
    for (const k of kegState()) {
      if (k.glassesTotal && k.glassesLeft === 0) add(`keg:${k.id}`, 'critical', { name: k.name, left: 0 });
      else if (k.glassesTotal && k.glassesLeft / k.glassesTotal <= 0.1) add(`keg:${k.id}`, 'warning', { name: k.name, left: k.glassesLeft });
    }
    for (const s of rows('SELECT key, ml, low_ml FROM stock_levels')) {
      if (s.ml <= 0) add(`stock:${s.key}`, 'critical', { name: s.key, left: 0 });
      else if (s.low_ml > 0 && s.ml <= s.low_ml) add(`stock:${s.key}`, 'warning', { name: s.key, left: Math.round(s.ml / 10) });
    }
    const waiting = row("SELECT COUNT(*) AS n FROM orders WHERE status = 'new' AND created_at < ?", Date.now() - 3 * 60000).n;
    if (waiting) add('orders', 'warning', { n: waiting, minutes: 3 });
    return bad;
  }

  async function notify(text, severity, extra = {}) {
    const url = setting('monitor_webhook');
    if (!url) return false;
    const min = setting('monitor_notify') || 'warning';
    if (min === 'off' || (min === 'critical' && severity !== 'critical' && !extra.force)) return false;
    try {
      const r = await fetch(url, { method: 'POST', body: text, headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: TEXT[lang].title, Priority: severity === 'critical' ? 'high' : 'default', Tags: extra.resolved ? 'white_check_mark' : severity === 'critical' ? 'rotating_light' : 'warning' }, signal: AbortSignal.timeout(5000) });
      return r.ok;
    } catch { return false; }
  }

  async function check() {
    if (running) return running;
    running = (async () => {
      const bad = await collect();
      const now = Date.now();
      for (const [key, v] of bad) {
        const n = (fails.get(key) || 0) + 1;
        fails.set(key, n);
        if (n < (DEBOUNCE[typeOf(key)] || 1)) continue;
        const open = row('SELECT * FROM alerts WHERE key = ? AND resolved_at IS NULL', key);
        if (open) { run('UPDATE alerts SET last_at = ?, severity = ?, params = ? WHERE id = ?', now, v.severity, JSON.stringify(v.params), open.id); continue; }
        const id = run('INSERT INTO alerts (key, severity, params, first_at, last_at) VALUES (?,?,?,?,?)', key, v.severity, JSON.stringify(v.params), now, now).lastInsertRowid;
        audit(db, 'system', null, 'alert_opened', { key });
        const sent = await notify(say(typeOf(key), v.params), v.severity);
        if (sent) run('UPDATE alerts SET notified = 1 WHERE id = ?', id);
      }
      for (const key of [...fails.keys()]) if (!bad.has(key)) fails.delete(key);
      for (const a of rows('SELECT * FROM alerts WHERE resolved_at IS NULL')) {
        if (bad.has(a.key)) continue;
        run('UPDATE alerts SET resolved_at = ? WHERE id = ?', now, a.id);
        audit(db, 'system', null, 'alert_resolved', { key: a.key });
        if (a.notified) await notify(`${TEXT[lang].resolved}: ${say(typeOf(a.key), JSON.parse(a.params))}`, a.severity, { resolved: true, force: true });
      }
      lastRun = now;
    })().finally(() => { running = null; });
    return running;
  }

  const active = () => rows('SELECT * FROM alerts WHERE resolved_at IS NULL ORDER BY CASE severity WHEN \'critical\' THEN 0 ELSE 1 END, first_at').map(alertOut);
  const timer = cfg.monitorIntervalMs === 0 ? null : setInterval(() => check().catch((e) => console.error('[monitor]', e.message)), cfg.monitorIntervalMs || 60000);
  if (timer) timer.unref();
  const first = cfg.monitorIntervalMs === 0 ? null : setTimeout(() => check().catch(() => {}), 8000);
  if (first) first.unref();

  route('GET', '/api/alerts', BAR, ({ res }) => U.sendJson(res, 200, { alerts: active(), checkedAt: lastRun }));
  const eventsOn = () => { try { return JSON.parse(setting('monitor_events') || '[]').filter((k) => EVENT_KEYS.includes(k)); } catch { return []; } };
  // Information messages (not alarms): only sent for the events ticked in Admin > Monitor, with low priority.
  async function notifyEvent(key, params) {
    if (!eventsOn().includes(key)) return false;
    const url = setting('monitor_webhook');
    if (!url || (setting('monitor_notify') || 'warning') === 'off') return false;
    try {
      const r = await fetch(url, { method: 'POST', body: TEXT[lang].events[key](params || {}), headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: TEXT[lang].title, Priority: 'low', Tags: 'information_source' }, signal: AbortSignal.timeout(5000) });
      return r.ok;
    } catch { return false; }
  }
  const settingsOut = () => ({
    webhookUrl: setting('monitor_webhook') || '',
    notify: setting('monitor_notify') || 'warning',
    internetUrl: internetUrl(),
    skip: skipped(),
    events: eventsOn(),
    eventKeys: EVENT_KEYS,
    diskWarnMb: cfg.diskWarnMb ?? 500,
  });
  route('GET', '/api/monitor', ADMIN, ({ res }) => U.sendJson(res, 200, {
    alerts: active(), checkedAt: lastRun, settings: settingsOut(), links: listLinks().map((l) => l.label),
    history: rows('SELECT * FROM alerts WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 50').map(alertOut),
  }));
  route('PUT', '/api/monitor', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req);
    const cur = settingsOut();
    const webhook = b.webhookUrl !== undefined ? str(b.webhookUrl, 300) : cur.webhookUrl;
    if (webhook && !/^https?:\/\/[^\s]+$/i.test(webhook)) throw U.httpError(400, 'invalid_webhook');
    const internet = b.internetUrl !== undefined ? str(b.internetUrl, 300) : cur.internetUrl;
    if (internet && !/^https?:\/\/[^\s]+$/i.test(internet)) throw U.httpError(400, 'invalid_url');
    const notifyLevel = b.notify !== undefined ? String(b.notify) : cur.notify;
    if (!['off', 'critical', 'warning'].includes(notifyLevel)) throw U.httpError(400, 'invalid_notify');
    const skip = Array.isArray(b.skip) ? b.skip.map((x) => str(x, 40)).filter(Boolean).slice(0, 30) : cur.skip;
    const events = Array.isArray(b.events) ? [...new Set(b.events.filter((k) => EVENT_KEYS.includes(k)))] : cur.events;
    setSetting('monitor_events', JSON.stringify(events));
    setSetting('monitor_webhook', webhook); setSetting('monitor_notify', notifyLevel); setSetting('monitor_internet_url', internet); setSetting('monitor_skip', JSON.stringify(skip));
    audit(db, 'admin', ip, 'monitor_settings_updated');
    U.sendJson(res, 200, { settings: settingsOut() });
  });
  route('POST', '/api/monitor/check', ADMIN, async ({ res }) => { await check(); U.sendJson(res, 200, { alerts: active(), checkedAt: lastRun }); });
  route('POST', '/api/monitor/test', ADMIN, async ({ res }) => {
    if (!setting('monitor_webhook')) throw U.httpError(400, 'no_webhook');
    const ok = await notify(TEXT[lang].test, 'warning', { force: true });
    if (!ok) throw U.httpError(502, 'webhook_failed');
    U.sendJson(res, 200, { ok: true });
  });

  return { check, active, notifyEvent, stop() { if (timer) clearInterval(timer); if (first) clearTimeout(first); } };
}

module.exports = { registerMonitor };
