'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');

let s; let admin; let port;
before(async () => {
  s = await start({});
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  port = Number(new URL(s.base).port);
});
after(() => s.stop());

// opens a stream and collects what arrives
function listen(path, cookie) {
  const got = [];
  const req = http.get({ host: '127.0.0.1', port, path, headers: cookie ? { Cookie: cookie } : {} });
  const done = new Promise((resolve) => req.on('response', (res) => { res.setEncoding('utf8'); res.on('data', (c) => got.push(c)); resolve(res); }));
  return { got, done, close: () => req.destroy() };
}
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

test('the live stream needs a sign-in and tells the screens when orders change', async () => {
  const anon = await s.call('GET', '/api/stream');
  assert.equal(anon.status, 401);
  const l = listen('/api/stream', admin);
  const res = await l.done;
  assert.match(res.headers['content-type'], /text\/event-stream/);
  await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  await s.call('POST', '/api/orders', { name: 'Ida', items: [{ id: 'mojito', qty: 1 }] });
  await wait();
  assert.match(l.got.join(''), /event: change\ndata: orders/);
  l.close();
});

test('the display stream needs the secret link', async () => {
  const tok = (await s.call('GET', '/api/display/config', undefined, admin)).json.path.split('k=')[1];
  assert.equal((await s.call('GET', '/api/display/stream?k=wrong')).status, 401);
  const l = listen(`/api/display/stream?k=${tok}`);
  await l.done;
  await s.call('POST', '/api/orders', { name: 'Bo', items: [{ id: 'mojito', qty: 1 }] });
  await wait();
  assert.match(l.got.join(''), /data: orders/);
  l.close();
});
