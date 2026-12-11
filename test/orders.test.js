'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

let s; let admin; let bar;
const order = (body, ip) => s.call('POST', '/api/orders', body, undefined, ip ? { 'x-forwarded-for': ip } : {});

before(async () => {
  s = await start();
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '482100' }, admin);
  bar = (await s.call('POST', '/api/bar/login', { pin: '482100' })).cookies.find((c) => c.startsWith('ph_bar='));
});
after(() => s.stop());

test('ordering is off until the admin turns it on; the menu says so', async () => {
  assert.equal((await s.call('GET', '/api/menu')).json.ordering.enabled, false);
  assert.equal((await order({ name: 'Anna', items: [{ id: 'mojito', qty: 1 }] })).json.error, 'orders_off');
  const r = await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  assert.equal(r.json.ordersEnabled, true);
  assert.equal(r.json.sonosMaxVolume, 70, 'other settings are left alone');
  assert.equal((await s.call('GET', '/api/menu')).json.ordering.enabled, true);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).json.ordering, true);
});

test('a guest orders with a name; bad orders are refused', async () => {
  assert.equal((await order({ name: '', items: [{ id: 'mojito', qty: 1 }] })).json.error, 'invalid_name');
  assert.equal((await order({ name: 'Anna', items: [] })).json.error, 'invalid_order');
  assert.equal((await order({ name: 'Anna', items: [{ id: 'findes-ikke', qty: 1 }] })).json.error, 'invalid_order');
  assert.equal((await order({ name: 'Anna', items: [{ id: 'mojito', qty: 1 }, { id: 'mojito', qty: 1 }] })).json.error, 'invalid_order', 'the same drink twice');
  assert.equal((await order({ name: 'Anna', items: [{ id: 'mojito', qty: 5 }, { id: 'gin-tonic', qty: 5 }, { id: 'cuba-libre', qty: 5 }, { id: 'hugo', qty: 5 }] })).json.error, 'invalid_order', 'too many in one order');
  const ok = await order({ name: '  Anna  ', items: [{ id: 'mojito', qty: 2 }, { id: 'gin-tonic', qty: 99 }] });
  assert.equal(ok.status, 201);
  assert.match(ok.json.token, /^[0-9a-f]{32}$/);
  const st = (await s.call('GET', `/api/orders/${ok.json.token}`)).json;
  assert.equal(st.name, 'Anna');
  assert.equal(st.status, 'new');
  assert.deepEqual(st.items.map((i) => [i.id, i.qty]), [['mojito', 2], ['gin-tonic', 5]], 'quantity is capped at 5');
  assert.equal(st.ahead, 0);
  assert.equal((await s.call('GET', '/api/orders/' + 'f'.repeat(32))).status, 404);
});

test('tables: admin keeps a list, and when required the guest must pick from it', async () => {
  assert.equal((await s.call('GET', '/api/tables', undefined, bar)).status, 401);
  const t = await s.call('PUT', '/api/tables', { tables: ['Bord 1', 'Bord 2', 'Bord 2', '', 'Terrassen'] }, admin);
  assert.deepEqual(t.json.tables, ['Bord 1', 'Bord 2', 'Terrassen']);
  await s.call('PUT', '/api/settings', { requireTable: true }, admin);
  const menu = (await s.call('GET', '/api/menu')).json.ordering;
  assert.deepEqual(menu.tables, ['Bord 1', 'Bord 2', 'Terrassen']);
  assert.equal(menu.requireTable, true);
  assert.equal((await order({ name: 'Bo', items: [{ id: 'mojito', qty: 1 }] })).json.error, 'invalid_table');
  assert.equal((await order({ name: 'Bo', table: 'Bord 9', items: [{ id: 'mojito', qty: 1 }] })).json.error, 'invalid_table');
  const ok = await order({ name: 'Bo', table: 'Bord 2', items: [{ id: 'mojito', qty: 1 }] });
  assert.equal(ok.status, 201);
  assert.equal((await s.call('GET', `/api/orders/${ok.json.token}`)).json.table, 'Bord 2');
  await s.call('PUT', '/api/settings', { requireTable: false }, admin);
  const noTable = await order({ name: 'Cy', table: 'Bord 1', items: [{ id: 'mojito', qty: 1 }] });
  assert.equal((await s.call('GET', `/api/orders/${noTable.json.token}`)).json.table, '', 'the table is ignored when the option is off');
  assert.deepEqual((await s.call('GET', '/api/menu')).json.ordering.tables, []);
});

test('the bar sees the queue, moves orders along, and a finished order counts as made drinks', async () => {
  await s.call('POST', '/api/pours/reset', {}, bar);
  const o = (await order({ name: 'Dorte', items: [{ id: 'mojito', qty: 2 }, { id: 'hugo', qty: 1 }] })).json;
  const list = (await s.call('GET', '/api/orders', undefined, bar)).json.orders;
  const mine = list.find((x) => x.id === o.id);
  assert.equal(mine.name, 'Dorte');
  assert.equal((await s.call('GET', '/api/orders')).status, 401, 'guests cannot read the queue');
  assert.equal((await s.call('PUT', `/api/orders/${o.id}`, { status: 'done' }, bar)).status, 409, 'cannot skip steps');
  assert.equal((await s.call('PUT', `/api/orders/${o.id}`, { status: 'preparing' }, bar)).status, 200);
  assert.equal((await s.call('GET', `/api/orders/${o.token}`)).json.status, 'preparing');
  const ready = await s.call('PUT', `/api/orders/${o.id}`, { status: 'ready' }, bar);
  assert.equal(ready.json.counters.total, 3);
  assert.equal(ready.json.counters.byDrink.mojito, 2);
  await s.call('PUT', `/api/orders/${o.id}`, { status: 'preparing' }, bar);
  const again = await s.call('PUT', `/api/orders/${o.id}`, { status: 'ready' }, bar);
  assert.equal(again.json.counters.total, 3, 'never counted twice');
  const done = await s.call('PUT', `/api/orders/${o.id}`, { status: 'done' }, bar);
  assert.ok(!done.json.orders.some((x) => x.id === o.id), 'done orders leave the queue');
  assert.equal((await s.call('GET', `/api/orders/${o.token}`)).json.status, 'done');
});

test('a guest can cancel only while nobody has started', async () => {
  const a = (await order({ name: 'Eva', items: [{ id: 'mojito', qty: 1 }] })).json;
  assert.equal((await s.call('POST', `/api/orders/${a.token}/cancel`, {})).json.status, 'cancelled');
  const b = (await order({ name: 'Finn', items: [{ id: 'mojito', qty: 1 }] })).json;
  await s.call('PUT', `/api/orders/${b.id}`, { status: 'preparing' }, bar);
  const r = await s.call('POST', `/api/orders/${b.token}/cancel`, {});
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'order_in_progress');
});

test('a drink that is out of stock cannot be ordered, and shows as unavailable', async () => {
  await s.call('PUT', '/api/stock', { key: 'hvid rom', out: true }, bar);
  const menu = (await s.call('GET', '/api/menu')).json.drinks;
  assert.equal(menu.find((d) => d.id === 'mojito').available, false);
  assert.equal(menu.find((d) => d.id === 'gin-tonic').available, true);
  assert.equal((await order({ name: 'Gitte', items: [{ id: 'mojito', qty: 1 }] })).json.error, 'drink_unavailable');
  await s.call('PUT', '/api/stock', { key: 'hvid rom', out: false }, bar);
});

test('with an active event only its drinks can be ordered', async () => {
  const ev = (await s.call('POST', '/api/events', { name: 'Fest', drinkIds: ['hugo'] }, admin)).json;
  await s.call('PUT', '/api/events/active', { id: ev.id }, admin);
  assert.equal((await order({ name: 'Hans', items: [{ id: 'mojito', qty: 1 }] })).json.error, 'invalid_order');
  assert.equal((await order({ name: 'Hans', items: [{ id: 'hugo', qty: 1 }] })).status, 201);
  await s.call('PUT', '/api/events/active', { id: null }, admin);
});

test('ordering is rate limited per address', async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await order({ name: 'Spam', items: [{ id: 'hugo', qty: 1 }] }, '203.0.113.9');
  assert.equal(last.status, 429);
});

test('the QR address can be a LAN address, and bad addresses are refused', async () => {
  assert.equal((await s.call('PUT', '/api/settings', { qrUrl: 'http://192.168.1.10:8090/' }, admin)).json.qrUrl, 'http://192.168.1.10:8090');
  assert.equal((await s.call('GET', '/api/events', undefined, admin)).json.menuUrl, 'http://192.168.1.10:8090/menu');
  for (const bad of ['javascript:alert(1)', 'http://x/y', 'ftp://a', 'nonsense']) assert.equal((await s.call('PUT', '/api/settings', { qrUrl: bad }, admin)).json.error, 'invalid_qr_url', bad);
  await s.call('PUT', '/api/settings', { qrUrl: '' }, admin);
});

test('everything logged is deleted after the retention period (150 days)', async () => {
  const db = s.app.db;
  assert.equal(s.app.cfg.retentionDays, 150);
  const old = Date.now() - 160 * 86400000; const recent = Date.now() - 140 * 86400000;
  db.prepare("INSERT INTO audit_log (ts, actor, action) VALUES (?, 'x', 'old'), (?, 'x', 'recent')").run(old, recent);
  db.prepare("INSERT INTO pours (ts, drink_id, drink_name) VALUES (?, 'mojito', 'Mojito'), (?, 'mojito', 'Mojito')").run(old, recent);
  const ins = db.prepare("INSERT INTO orders (token, name, status, items, created_at, updated_at) VALUES (?, 'x', 'done', '[]', ?, ?)");
  ins.run('o'.repeat(32), old, old); ins.run('r'.repeat(32), recent, recent);
  const dir = s.app.cfg.dataDir;
  const s2 = await start({ dataDir: dir });
  try {
    const n = (sql) => s2.app.db.prepare(sql).get().n;
    assert.equal(n("SELECT COUNT(*) n FROM audit_log WHERE action IN ('old','recent')"), 1);
    assert.equal(n("SELECT COUNT(*) n FROM audit_log WHERE action = 'old'"), 0);
    assert.equal(n(`SELECT COUNT(*) n FROM pours WHERE ts = ${old}`), 0);
    assert.equal(n(`SELECT COUNT(*) n FROM pours WHERE ts = ${recent}`), 1);
    assert.equal(n(`SELECT COUNT(*) n FROM orders WHERE created_at = ${old}`), 0);
    assert.equal(n(`SELECT COUNT(*) n FROM orders WHERE created_at = ${recent}`), 1);
  } finally { await s2.stop(); }
});

test('tables and order settings survive export and import', async () => {
  await s.call('PUT', '/api/tables', { tables: ['A', 'B'] }, admin);
  await s.call('PUT', '/api/settings', { requireTable: true, qrUrl: 'http://192.168.1.10:8090' }, admin);
  const data = JSON.parse((await s.call('GET', '/api/export', undefined, admin)).text);
  await s.call('PUT', '/api/tables', { tables: [] }, admin);
  await s.call('PUT', '/api/settings', { requireTable: false, qrUrl: '' }, admin);
  assert.equal((await s.call('POST', '/api/import', data, admin)).status, 200);
  assert.deepEqual((await s.call('GET', '/api/tables', undefined, admin)).json.tables, ['A', 'B']);
  const st = (await s.call('GET', '/api/settings', undefined, admin)).json;
  assert.equal(st.requireTable, true);
  assert.equal(st.qrUrl, 'http://192.168.1.10:8090');
});

test('the recipe book is for the bar and admin only', async () => {
  assert.notEqual((await s.call('GET', '/recipes')).status, 200);
  assert.equal((await s.call('GET', '/recipes', undefined, bar)).status, 200);
  assert.equal((await s.call('GET', '/recipes', undefined, admin)).status, 200);
});
