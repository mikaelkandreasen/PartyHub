'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

let s; let admin; let bar;
before(async () => {
  s = await start({});
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '135790' }, admin);
  bar = (await s.call('POST', '/api/bar/login', { pin: '135790' })).cookies.find((c) => c.startsWith('ph_bar='));
});
after(() => s.stop());

test('song requests: off by default, on by the admin, rate limited, approved by the bar, shown on the display', async () => {
  assert.equal((await s.call('POST', '/api/requests', { name: 'Ida', text: 'ABBA - Dancing Queen' })).json.error, 'requests_off');
  assert.equal((await s.call('PUT', '/api/requests/config', { enabled: true }, bar)).status, 401);
  await s.call('PUT', '/api/requests/config', { enabled: true }, admin);
  assert.equal((await s.call('GET', '/api/menu')).json.requests, true);
  assert.equal((await s.call('POST', '/api/requests', { name: 'Ida', text: '' })).status, 400);
  const r = await s.call('POST', '/api/requests', { name: 'Ida', text: 'ABBA - Dancing Queen' });
  assert.equal(r.status, 201);
  assert.equal((await s.call('GET', '/api/requests')).status, 401);
  const list = (await s.call('GET', '/api/requests', undefined, bar)).json.requests;
  assert.equal(list.length, 1);
  const tok = (await s.call('GET', '/api/display/config', undefined, admin)).json.path.split('k=')[1];
  assert.deepEqual((await s.call('GET', `/api/display?k=${tok}`)).json.requests, [], 'not on the screen before it is approved');
  await s.call('PUT', `/api/requests/${list[0].id}`, { status: 'approved' }, bar);
  assert.deepEqual((await s.call('GET', `/api/display?k=${tok}`)).json.requests, [{ name: 'Ida', text: 'ABBA - Dancing Queen' }]);
  await s.call('PUT', `/api/requests/${list[0].id}`, { status: 'played' }, bar);
  assert.deepEqual((await s.call('GET', `/api/display?k=${tok}`)).json.requests, []);
  assert.equal((await s.call('PUT', `/api/requests/${list[0].id}`, { status: 'nope' }, bar)).status, 400);
  for (let i = 0; i < 6; i++) await s.call('POST', '/api/requests', { name: 'Spam', text: `x${i}` });
  assert.equal((await s.call('POST', '/api/requests', { name: 'Spam', text: 'y' })).status, 429);
});
