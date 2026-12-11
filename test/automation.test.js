'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');
const { registerAutomation } = require('../src/automation');

let s; let admin; let srv; const got = [];
before(async () => {
  srv = http.createServer((req, res) => { const c = []; req.on('data', (x) => c.push(x)); req.on('end', () => { got.push(JSON.parse(Buffer.concat(c).toString())); res.end('ok'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  s = await start({});
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
});
after(async () => { await s.stop(); srv.close(); });
const wait = () => new Promise((r) => setTimeout(r, 250));

test('automation webhook: needs the admin, validates the address, sends a test and order events', async () => {
  const url = `http://127.0.0.1:${srv.address().port}/hook`;
  assert.equal((await s.call('GET', '/api/automation')).status, 401);
  assert.equal((await s.call('PUT', '/api/automation', { url: 'ftp://x' }, admin)).json.error, 'invalid_url');
  assert.equal((await s.call('POST', '/api/automation/test', {}, admin)).json.error, 'no_webhook');
  await s.call('PUT', '/api/automation', { url, events: ['order_new', 'order_ready'] }, admin);
  const t = await s.call('POST', '/api/automation/test', {}, admin);
  assert.equal(t.json.ok, true, 'the test message is always sent');
  assert.equal(got.pop().event, 'test');
  got.length = 0;
  await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  await s.call('POST', '/api/orders', { name: 'Ida', items: [{ id: 'mojito', qty: 1 }] });
  await wait();
  assert.equal(got.length, 1);
  assert.equal(got[0].event, 'order_new');
  assert.equal(got[0].name, 'Ida');
});

test('happy hour start and end are announced once each', async () => {
  const sent = []; const store = new Map();
  let active = [];
  const a = registerAutomation({ route() {}, ADMIN: 0, db: null, setting: (k) => store.get(k), setSetting: (k, v) => store.set(k, v), audit() {}, U: {}, str: String, cfg: { monitorIntervalMs: 0 }, agenda: () => ({ active }) });
  store.set('automation_url', `http://127.0.0.1:${srv.address().port}/hook`);
  got.length = 0;
  a.tick();
  active = [{ id: 1, kind: 'happy', title: 'Happy hour', endsAt: 1 }];
  a.tick(); a.tick();
  await wait();
  assert.deepEqual(got.map((g) => g.event), ['happy_hour_start']);
  active = [];
  a.tick();
  await wait();
  assert.deepEqual(got.map((g) => g.event), ['happy_hour_start', 'happy_hour_end']);
  assert.equal(sent.length, 0);
});
