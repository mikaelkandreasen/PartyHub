'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');

let s; let admin; let bar; let hook; let hookUrl; let sink; const posts = [];
let alive;   // a pretend karaoke server

before(async () => {
  sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { posts.push({ body: b, title: req.headers.title, priority: req.headers.priority }); res.end('ok'); }); });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${sink.address().port}/topic`;
  alive = http.createServer((req, res) => res.end('hi'));
  await new Promise((r) => alive.listen(0, '127.0.0.1', r));
  s = await start();
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '482100' }, admin);
  bar = (await s.call('POST', '/api/bar/login', { pin: '482100' })).cookies.find((c) => c.startsWith('ph_bar='));
  await s.call('PUT', '/api/monitor', { internetUrl: '', webhookUrl: hookUrl, notify: 'warning' }, admin);
  void hook;
});
after(async () => { await s.stop(); sink.close(); alive.close(); });

const alerts = async () => (await s.call('GET', '/api/alerts', undefined, bar)).json.alerts;

test('a link that is down opens an alarm after two checks, and closes when it is back', async () => {
  const live = `http://127.0.0.1:${alive.address().port}/`;
  await s.call('PUT', '/api/links', { links: [{ label: 'Karaoke', icon: '🎤', url: 'http://127.0.0.1:1/' }, { label: 'Photobooth', icon: '📸', url: live }] }, admin);
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.deepEqual((await alerts()).filter((a) => a.type === 'link'), [], 'one blip is not an alarm');
  await s.call('POST', '/api/monitor/check', {}, admin);
  const a = (await alerts()).filter((x) => x.type === 'link');
  assert.equal(a.length, 1);
  assert.equal(a[0].params.name, 'Karaoke');
  assert.equal(a[0].severity, 'critical');
  assert.match(a[0].message, /Karaoke/);
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.equal((await alerts()).filter((x) => x.type === 'link').length, 1, 'still one, not a new alarm each minute');
  await s.call('PUT', '/api/links', { links: [{ label: 'Karaoke', icon: '🎤', url: live }] }, admin);
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.deepEqual((await alerts()).filter((x) => x.type === 'link'), []);
  const hist = (await s.call('GET', '/api/monitor', undefined, admin)).json.history;
  assert.ok(hist.some((h) => h.key === 'link:Karaoke' && h.resolvedAt));
});

test('the webhook gets one message when an alarm opens and one when it is fine again', async () => {
  assert.ok(posts.some((p) => /Karaoke/.test(p.body) && p.priority === 'high'), 'alarm pushed');
  assert.ok(posts.some((p) => /Karaoke/.test(p.body) && /(OK igen|OK again)/.test(p.body)), 'all-clear pushed');
  assert.equal(posts.filter((p) => /svarer ikke|not answering/.test(p.body) && !/(OK igen|OK again)/.test(p.body)).length, 1, 'only once');
});

test('beer running out and a forgotten order raise warnings', async () => {
  await s.call('PUT', '/api/links', { links: [] }, admin);
  const k = (await s.call('POST', '/api/kegs', { name: 'Pilsner', volumeL: 4, glassCl: 40 }, admin)).json;
  for (let i = 0; i < 9; i++) await s.call('POST', `/api/kegs/${k.id}/pour`, { delta: 1 }, bar);
  await s.call('POST', '/api/monitor/check', {}, admin);
  let list = await alerts();
  const keg = list.find((a) => a.type === 'keg');
  assert.ok(keg && keg.severity === 'warning', JSON.stringify(list));
  await s.call('POST', `/api/kegs/${k.id}/pour`, { delta: 1 }, bar);
  await s.call('POST', '/api/monitor/check', {}, admin);
  list = await alerts();
  assert.equal(list.find((a) => a.type === 'keg').severity, 'critical');
  assert.match(list.find((a) => a.type === 'keg').message, /tom|empty/);
  await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  const o = await s.call('POST', '/api/orders', { name: 'Eva', items: [{ id: 'mojito', qty: 1 }] });
  s.app.db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(Date.now() - 10 * 60000, o.json.id);
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.ok((await alerts()).some((a) => a.type === 'orders'));
  await s.call('PUT', `/api/orders/${o.json.id}`, { status: 'ready' }, bar);
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.ok(!(await alerts()).some((a) => a.type === 'orders'), 'closes when the order is handled');
});

test('no internet: opens after three checks; links can be left out; settings are validated', async () => {
  await s.call('PUT', '/api/monitor', { internetUrl: 'http://127.0.0.1:1/' }, admin);
  for (let i = 0; i < 2; i++) await s.call('POST', '/api/monitor/check', {}, admin);
  assert.ok(!(await alerts()).some((a) => a.type === 'internet'));
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.ok((await alerts()).some((a) => a.type === 'internet'));
  await s.call('PUT', '/api/monitor', { internetUrl: '' }, admin);
  await s.call('POST', '/api/monitor/check', {}, admin);
  assert.ok(!(await alerts()).some((a) => a.type === 'internet'));
  assert.equal((await s.call('PUT', '/api/monitor', { webhookUrl: 'javascript:alert(1)' }, admin)).json.error, 'invalid_webhook');
  assert.equal((await s.call('PUT', '/api/monitor', { notify: 'loud' }, admin)).json.error, 'invalid_notify');
  await s.call('PUT', '/api/links', { links: [{ label: 'Skip me', icon: '', url: 'http://127.0.0.1:1/' }] }, admin);
  await s.call('PUT', '/api/monitor', { skip: ['Skip me'] }, admin);
  for (let i = 0; i < 3; i++) await s.call('POST', '/api/monitor/check', {}, admin);
  assert.ok(!(await alerts()).some((a) => a.type === 'link'));
});

test('alarms are for the bar and admin only; the test message reaches the webhook', async () => {
  assert.equal((await s.call('GET', '/api/alerts')).status, 401);
  assert.equal((await s.call('GET', '/api/monitor', undefined, bar)).status, 401);
  assert.equal((await s.call('POST', '/api/monitor/check', {}, bar)).status, 401);
  const before = posts.length;
  assert.equal((await s.call('POST', '/api/monitor/test', {}, admin)).status, 200);
  assert.equal(posts.length, before + 1);
});
