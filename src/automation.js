'use strict';

// Outgoing automation: PartyHub tells another system (Home Assistant, Node-RED, ...) when something happens, with a
// small JSON POST to one URL. In Home Assistant that is a "Webhook" trigger: http://<ha>:8123/api/webhook/<id>.
// Events: happy_hour_start, happy_hour_end, info_start, info_end, order_new, order_ready, started.
// The body is {"event": "...", "title": "...", ...}; nothing is sent if no URL is set, and a failure never disturbs the bar.

const EVENTS = ['happy_hour_start', 'happy_hour_end', 'order_new', 'order_ready', 'started'];

function registerAutomation(ctx) {
  const { route, ADMIN, db, setting, setSetting, audit, U, str, agenda, cfg } = ctx;
  const url = () => setting('automation_url') || '';
  const enabled = () => { try { const e = JSON.parse(setting('automation_events') || 'null'); return Array.isArray(e) ? e.filter((k) => EVENTS.includes(k)) : EVENTS; } catch { return EVENTS; } };
  const last = { at: 0, ok: null, event: '', error: '' };

  async function fire(event, payload = {}) {
    if (!url() || (event !== 'test' && !enabled().includes(event))) return false;
    try {
      const r = await fetch(url(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, at: Date.now(), ...payload }), signal: AbortSignal.timeout(4000) });
      Object.assign(last, { at: Date.now(), ok: r.ok, event, error: r.ok ? '' : `HTTP ${r.status}` });
      return r.ok;
    } catch (e) { Object.assign(last, { at: Date.now(), ok: false, event, error: e.name === 'TimeoutError' ? 'timeout' : 'unreachable' }); return false; }
  }

  // start/end of happy hours and announcements: compare the active entries once a minute
  let known = null;
  function tick() {
    const now = agenda().active;
    const ids = new Map(now.map((e) => [e.id, e]));
    if (known) {
      for (const [id, e] of ids) if (!known.has(id)) fire(e.kind === 'happy' ? 'happy_hour_start' : 'info_start', { title: e.title, endsAt: e.endsAt });
      for (const [id, e] of known) if (!ids.has(id)) fire(e.kind === 'happy' ? 'happy_hour_end' : 'info_end', { title: e.title });
    }
    known = ids;
  }
  const timer = cfg.monitorIntervalMs === 0 ? null : setInterval(tick, 30000);
  tick();

  const out = () => ({ url: url(), events: enabled(), all: [...EVENTS, 'info_start', 'info_end'], last });
  route('GET', '/api/automation', ADMIN, ({ res }) => U.sendJson(res, 200, out()));
  route('PUT', '/api/automation', ADMIN, async ({ req, res, ip }) => {
    const b = await U.readJson(req);
    const u = b.url !== undefined ? str(b.url, 300) : url();
    if (u && !/^https?:\/\/[^\s]+$/i.test(u)) throw U.httpError(400, 'invalid_url');
    setSetting('automation_url', u);
    if (Array.isArray(b.events)) setSetting('automation_events', JSON.stringify([...new Set(b.events.filter((k) => EVENTS.concat(['info_start', 'info_end']).includes(k)))]));
    audit(db, 'admin', ip, 'automation_updated');
    U.sendJson(res, 200, out());
  });
  route('POST', '/api/automation/test', ADMIN, async ({ res }) => {
    if (!url()) throw U.httpError(400, 'no_webhook');
    const ok = await fire('test', {});
    U.sendJson(res, 200, { ok, last });
  });
  return { fire, tick, stop() { if (timer) clearInterval(timer); } };
}

module.exports = { registerAutomation, EVENTS };
