'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

let s; let admin;
before(async () => {
  s = await start();
  const r = await s.call('POST', '/api/login', { password: 'pw' });
  assert.equal(r.status, 200);
  admin = r.cookies.find((c) => c.startsWith('ph_admin='));
});
after(() => s.stop());

test('health and version are public', async () => {
  assert.equal((await s.call('GET', '/healthz')).json.ok, true);
  assert.match((await s.call('GET', '/api/version')).json.version, /^\d+\.\d+\.\d+$/);
});

test('everything else needs a login', async () => {
  for (const url of ['/api/drinks', '/api/links', '/api/bar', '/api/audit', '/api/logins', '/api/2fa']) {
    assert.equal((await s.call('GET', url)).status, 401, url);
  }
  const page = await s.call('GET', '/admin');
  assert.equal(page.status, 302);
  assert.match(page.location, /^\/login\?next=/);
  assert.equal((await s.call('GET', '/bar')).status, 302);
});

test('wrong password is refused and audited', async () => {
  const bad = await s.call('POST', '/api/login', { password: 'nope' });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error, 'wrong_password');
  const log = (await s.call('GET', '/api/audit', undefined, admin)).json.entries;
  assert.ok(log.some((e) => e.action === 'login_failed'));
});

test('first start fills the menu and the two quick links', async () => {
  const { drinks } = (await s.call('GET', '/api/drinks', undefined, admin)).json;
  assert.ok(drinks.length >= 15);
  assert.ok(drinks.every((d) => d.ingredients.length > 0));
  const { links } = (await s.call('GET', '/api/links', undefined, admin)).json;
  assert.deepEqual(links.map((l) => l.label), ['Karaoke', 'Photobooth']);
});

test('drinks: create, update, hide, delete (and validation)', async () => {
  assert.equal((await s.call('POST', '/api/drinks', { name: '', ingredients: ['1 cl x'] }, admin)).json.error, 'invalid_name');
  assert.equal((await s.call('POST', '/api/drinks', { name: 'Empty' }, admin)).json.error, 'invalid_ingredients');
  const c = await s.call('POST', '/api/drinks', { name: 'Test Spritz', category: 'Test', ingredients: ['6 cl prosecco', ' ', '2 cl soda'], steps: ['Stir'], emoji: '🧪' }, admin);
  assert.equal(c.status, 201);
  assert.deepEqual(c.json.ingredients, ['6 cl prosecco', '2 cl soda']);
  assert.equal(c.json.id, 'test-spritz');
  const dup = await s.call('POST', '/api/drinks', { name: 'Test Spritz', ingredients: ['1 cl x'] }, admin);
  assert.equal(dup.json.id, 'test-spritz-2');

  const u = await s.call('PUT', `/api/drinks/${c.json.id}`, { ...c.json, name: 'Test Spritz II', active: false }, admin);
  assert.equal(u.json.name, 'Test Spritz II');
  assert.equal(u.json.active, false);
  const bar = (await s.call('GET', '/api/bar', undefined, admin)).json;
  assert.ok(!bar.drinks.some((d) => d.id === c.json.id), 'hidden drinks are not on the bar');

  assert.equal((await s.call('DELETE', `/api/drinks/${c.json.id}`, undefined, admin)).status, 200);
  assert.equal((await s.call('DELETE', `/api/drinks/${c.json.id}`, undefined, admin)).status, 404);
  const log = (await s.call('GET', '/api/audit', undefined, admin)).json.entries.map((e) => e.action);
  for (const a of ['drink_created', 'drink_updated', 'drink_deleted']) assert.ok(log.includes(a), a);
});

test('links: only http(s) addresses are accepted', async () => {
  const bad = await s.call('PUT', '/api/links', { links: [{ label: 'x', url: 'javascript:alert(1)' }] }, admin);
  assert.equal(bad.json.error, 'invalid_link');
  const ok = await s.call('PUT', '/api/links', { links: [{ label: 'Karaoke', icon: '🎤', url: 'http://nuc:8085' }] }, admin);
  assert.equal(ok.status, 200);
  assert.equal((await s.call('GET', '/api/links', undefined, admin)).json.links[0].url, 'http://nuc:8085');
});

test('bar view is a kiosk: it drops the admin login and only opens the bar data', async () => {
  const page = await s.call('GET', '/bar', undefined, admin);
  assert.equal(page.status, 200);
  assert.match(page.text, /bar\.js/);
  const bar = page.cookies.find((c) => c.startsWith('ph_bar='));
  assert.ok(bar, 'bar token issued');
  assert.ok(page.cookies.some((c) => c === 'ph_admin='), 'admin cookie cleared');
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).status, 200);
  for (const url of ['/api/drinks', '/api/links', '/api/audit', '/api/logins']) assert.equal((await s.call('GET', url, undefined, bar)).status, 401, url);
  assert.equal((await s.call('PUT', '/api/links', { links: [] }, bar)).status, 401);
  assert.equal((await s.call('GET', '/admin', undefined, bar)).status, 302);
  // the admin session was ended in the login history, with the reason
  const fresh = await s.call('POST', '/api/login', { password: 'pw' });
  const ck = fresh.cookies.find((c) => c.startsWith('ph_admin='));
  const { logins } = (await s.call('GET', '/api/logins', undefined, ck)).json;
  assert.ok(logins.some((l) => l.endReason === 'bar'));
});

test('login history records sessions', async () => {
  const fresh = await s.call('POST', '/api/login', { password: 'pw' });
  const ck = fresh.cookies.find((c) => c.startsWith('ph_admin='));
  const { logins } = (await s.call('GET', '/api/logins', undefined, ck)).json;
  assert.ok(logins.length >= 1);
  assert.equal(logins[0].method, 'password');
  assert.equal(logins[0].current, true);
});

test('pages never serve files outside public/', async () => {
  assert.equal((await s.call('GET', '/assets/..%2Fserver.js')).status, 404);
  assert.equal((await s.call('GET', '/assets/nope.js')).status, 404);
  assert.equal((await s.call('GET', '/assets/style.css')).status, 200);
});

test('cross-site writes are refused', async () => {
  const res = await fetch(`${s.base}/api/links`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', cookie: admin }, body: JSON.stringify({ links: [] }) });
  assert.equal(res.status, 403);
});
