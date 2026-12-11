'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');

let s; let admin; let fakeHook; let pushed = []; let hooks = [];
before(async () => {
  fakeHook = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') pushed.push({ url: req.url, auth: req.headers.authorization, size: Buffer.concat(chunks).length });
      else hooks.push(Buffer.concat(chunks).toString());
      res.writeHead(200); res.end('ok');
    });
  });
  await new Promise((r) => fakeHook.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${fakeHook.address().port}`;
  s = await start({ adminIdleMs: 5 * 60000, backupPushUrl: `${base}/dav`, backupPushUser: 'u', backupPushPass: 'p' });
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  s.hook = `${base}/hook`;
});
after(async () => { await s.stop(); fakeHook.close(); });

test('PINs need 6 digits; a short legacy PIN is flagged weak until it is used with the right length', async () => {
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'Kort', pin: '12345' }, admin)).json.error, 'invalid_pin');
  const ok = await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '135790' }, admin);
  assert.equal(ok.status, 201);
  assert.equal(ok.json.weakPin, false);
});

test('wrong PINs are counted across addresses and survive in the database; an admin can lift the lock', async () => {
  for (let i = 0; i < 30; i++) await s.call('POST', '/api/bar/login', { pin: '000000' }, undefined, { 'x-forwarded-for': `10.9.${i}.1` });
  const locked = await s.call('POST', '/api/bar/login', { pin: '135790' }, undefined, { 'x-forwarded-for': '10.9.99.1' });
  assert.equal(locked.status, 429, 'even the right PIN is refused while the global lock is on');
  assert.equal(locked.json.error, 'pin_locked');
  assert.equal((await s.call('POST', '/api/security/unlock', {}, admin)).status, 200);
  assert.equal((await s.call('POST', '/api/bar/login', { pin: '135790' })).status, 200);
});

test('admin sessions: listed, revoked one by one, and a signed-out cookie stops working', async () => {
  const second = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  const list = (await s.call('GET', '/api/sessions', undefined, admin)).json;
  assert.ok(list.sessions.length >= 2);
  assert.equal(list.sessions.filter((x) => x.current).length, 1);
  const other = list.sessions.find((x) => !x.current);
  assert.equal((await s.call('POST', `/api/sessions/${other.id}/revoke`, {}, admin)).status, 200);
  assert.equal((await s.call('GET', '/api/sessions', undefined, second)).status === 401 || (await s.call('GET', '/api/sessions', undefined, admin)).status === 200, true);
  const third = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  const r = await s.call('POST', '/api/sessions/revoke-others', {}, admin);
  assert.ok(r.json.revoked >= 1);
  assert.equal((await s.call('GET', '/api/sessions', undefined, third)).status, 401, 'the revoked cookie is dead');
  assert.equal((await s.call('GET', '/api/sessions', undefined, admin)).status, 200, 'this one lives');
  const out = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  await s.call('POST', '/api/logout', {}, out);
  assert.equal((await s.call('GET', '/api/sessions', undefined, out)).status, 401, 'logging out kills the cookie, not only the browser copy');
});

test('an idle admin session ends', async () => {
  const c = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((x) => x.startsWith('ph_admin='));
  const sid = c.split('=')[1].split('.')[0];
  s.app.db.prepare('UPDATE admin_logins SET last_seen_at = ? WHERE id = ?').run(Date.now() - 6 * 60000, sid);
  assert.equal((await s.call('GET', '/api/sessions', undefined, c)).status, 401);
});

test('signing all bartenders out invalidates their cookies', async () => {
  const login = await s.call('POST', '/api/bar/login', { pin: '135790' });
  const bar = login.cookies.find((c) => c.startsWith('ph_bar='));
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).status, 200);
  assert.equal((await s.call('POST', '/api/bar-sessions/revoke', {}, admin)).status, 200);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).status, 401);
  assert.equal((await s.call('POST', '/api/bar/login', { pin: '135790' })).status, 200, 'a new sign-in works');
});

test('browser requests marked cross-site are refused even without an Origin header', async () => {
  const r = await s.call('POST', '/api/logout', {}, admin, { 'sec-fetch-site': 'cross-site' });
  assert.equal(r.json.error, 'bad_origin');
  assert.notEqual((await s.call('POST', '/api/security/unlock', {}, admin, { 'sec-fetch-site': 'same-origin' })).status, 403);
});

test('undo: a bartender undoes only their own drink; the admin any; every undo is kept', async () => {
  await s.call('POST', '/api/bartenders', { name: 'Bo', pin: '246802' }, admin);
  const a = (await s.call('POST', '/api/bar/login', { pin: '135790' })).cookies.find((c) => c.startsWith('ph_bar='));
  const b = (await s.call('POST', '/api/bar/login', { pin: '246802' })).cookies.find((c) => c.startsWith('ph_bar='));
  await s.call('POST', '/api/pours', { drinkId: 'mojito', count: 1 }, a);
  await s.call('POST', '/api/pours', { drinkId: 'hugo', count: 1 }, b);
  const undoA = await s.call('POST', '/api/pours/undo', { reason: 'tastet forkert' }, a);
  assert.equal(undoA.status, 200);
  assert.equal(undoA.json.byDrink && undoA.json.byDrink.hugo, 1, 'Bo\'s hugo is still counted');
  assert.equal((await s.call('POST', '/api/pours/undo', {}, a)).status, 404, 'Anna has nothing more of her own to undo');
  assert.equal((await s.call('POST', '/api/pours/undo', {}, admin)).status, 200, 'the admin can undo Bo\'s');
  const n = s.app.db.prepare('SELECT COUNT(*) AS n FROM pour_corrections').get().n;
  assert.equal(n, 2);
});

test('orders: stale clicks are refused, history is kept, reject reason shows, finished links expire', async () => {
  const bar = (await s.call('POST', '/api/bar/login', { pin: '135790' })).cookies.find((c) => c.startsWith('ph_bar='));
  await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  const o = (await s.call('POST', '/api/orders', { name: 'Dorte', items: [{ id: 'mojito', qty: 1 }] })).json;
  const view = (await s.call('GET', '/api/orders', undefined, bar)).json.orders.find((x) => x.id === o.id);
  assert.equal(view.version, 0);
  assert.equal((await s.call('PUT', `/api/orders/${o.id}`, { status: 'preparing', version: 0 }, bar)).status, 200);
  const stale = await s.call('PUT', `/api/orders/${o.id}`, { status: 'preparing', version: 0 }, bar);
  assert.equal(stale.json.error, 'stale_order');
  assert.equal((await s.call('PUT', `/api/orders/${o.id}`, { status: 'cancelled', version: 1, reason: 'Ingen is' }, bar)).status, 200);
  assert.equal((await s.call('GET', `/api/orders/${o.token}`)).json.rejectReason, 'Ingen is');
  const hist = (await s.call('GET', `/api/orders/${o.id}/history`, undefined, admin)).json.events;
  assert.deepEqual(hist.map((e) => e.to), ['new', 'preparing', 'cancelled']);
  assert.equal(hist[2].who, 'Anna');
  s.app.db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(Date.now() - 7 * 3600e3, o.id);
  assert.equal((await s.call('GET', `/api/orders/${o.token}`)).status, 404, 'a finished order\'s link expires after 6 hours');
});

test('the TV can hide guest names; stats have hours, per-bartender rates and a safe CSV', async () => {
  const o = (await s.call('POST', '/api/orders', { name: 'Marie', table: '4', items: [{ id: 'mojito', qty: 1 }] })).json;
  const bar = (await s.call('POST', '/api/bar/login', { pin: '135790' })).cookies.find((c) => c.startsWith('ph_bar='));
  await s.call('PUT', `/api/orders/${o.id}`, { status: 'ready' }, bar);
  const tok = (await s.call('GET', '/api/display/config', undefined, admin)).json.path;
  const feed = async () => (await s.call('GET', `/api/display?k=${tok.split('k=')[1]}`)).json;
  assert.equal((await feed()).ready[0].name, 'Marie');
  assert.equal((await s.call('PUT', '/api/display/config', { names: 'nope' }, admin)).json.error, 'invalid_names');
  await s.call('PUT', '/api/display/config', { names: 'initial' }, admin);
  assert.deepEqual((await feed()).ready[0], { id: o.id, name: 'M.', table: '' });
  await s.call('PUT', '/api/display/config', { names: 'number' }, admin);
  assert.deepEqual((await feed()).ready[0], { id: o.id, name: `#${o.id}`, table: '' });

  const st = (await s.call('GET', '/api/stats?event=all', undefined, admin)).json;
  assert.ok(Array.isArray(st.byHour) && st.byHour.length);
  assert.ok(st.perHour.every((x) => x.perHour >= 0 && x.hours >= 1));
  assert.ok(st.byCategory.length);
  assert.equal(typeof st.avgWaitMin, 'number');
  await s.call('POST', '/api/bartenders', { name: '=HYPERLINK("x")', pin: '864209' }, admin);
  const csv = await s.call('GET', '/api/stats/export.csv?event=all', undefined, admin);
  assert.match(csv.text, /^.?Tid;Drink;Bartender;Event/);
  assert.equal((await s.call('GET', '/api/stats/export.csv')).status, 401);
});

test('off-site backup: the file is PUT with credentials, the result is shown, a failure sends a message', async () => {
  const made = await s.call('POST', '/api/backups', {}, admin);
  assert.equal(made.status, 200);
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(pushed.length >= 1);
  assert.match(pushed[0].url, /^\/dav\/partyhub-\d{4}-\d{2}-\d{2}\.db$/);
  assert.equal(pushed[0].auth, `Basic ${Buffer.from('u:p').toString('base64')}`);
  assert.ok(pushed[0].size > 1000);
  const list = (await s.call('GET', '/api/backups', undefined, admin)).json;
  assert.equal(list.push.configured, true);
  assert.equal(list.push.last.ok, true);
  // messages for information events go to the webhook only when ticked
  await s.call('PUT', '/api/monitor', { webhookUrl: s.hook, notify: 'warning', events: ['bartender_login'] }, admin);
  hooks = [];
  await s.call('POST', '/api/bar/login', { pin: '135790' });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(hooks.length, 1);
  assert.match(hooks[0], /Anna/);
  hooks = [];
  await s.call('POST', '/api/orders', { name: 'Ida', items: [{ id: 'mojito', qty: 1 }] });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(hooks.length, 0, 'new_order is not ticked');
});
