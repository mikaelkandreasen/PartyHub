'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');

const { pretendKE, pretendSonos } = require('./fakes');

let s; let admin; let ke; let sonos; let feed; let bar; let tok;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);

before(async () => {
  ke = pretendKE(); await new Promise((r) => ke.server.listen(0, '127.0.0.1', r));
  sonos = pretendSonos(); await new Promise((r) => sonos.listen(0, '127.0.0.1', r));
  feed = http.createServer((req, res) => {
    if (req.url.startsWith('/api/display/TOK/photos')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ event: { name: 'Fest' }, photos: [{ id: 'p1', createdAt: 2 }, { id: '../evil', createdAt: 1 }, { id: 'p2', createdAt: 1 }] })); }
    if (req.url === '/api/display/TOK/photo/p1') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png); }
    if (req.url === '/api/display/TOK/photo/p2') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<script>alert(1)</script>'); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => feed.listen(0, '127.0.0.1', r));
  s = await start({ sonosPort: sonos.address().port });
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '482100' }, admin);
  bar = (await s.call('POST', '/api/bar/login', { pin: '482100' })).cookies.find((c) => c.startsWith('ph_bar='));
  tok = (await s.call('GET', '/api/display/config', undefined, admin)).json;
});
after(async () => { await s.stop(); ke.seen.socks.forEach((x) => x.destroy()); ke.server.close(); sonos.close(); feed.close(); });

const k = () => (tok.path.split('k=')[1]);
const get = (extra = '') => s.call('GET', `/api/display?k=${k()}${extra}`);

test('the display needs the secret link; the bar and admin can open it too', async () => {
  assert.equal((await s.call('GET', '/api/display')).status, 401);
  assert.equal((await s.call('GET', '/api/display?k=nope')).status, 401);
  assert.equal((await get()).status, 200);
  assert.equal((await s.call('GET', '/api/display', undefined, bar)).status, 200);
  assert.equal((await s.call('GET', '/display')).status, 200, 'the page itself is public; the data is not');
  assert.equal((await s.call('GET', '/api/display/config')).status, 401);
  assert.equal((await s.call('GET', '/api/display/config', undefined, bar)).status, 401);
  const old = k();
  const renewed = await s.call('POST', '/api/display/token', {}, admin);
  tok = renewed.json;
  assert.notEqual(k(), old);
  assert.equal((await s.call('GET', `/api/display?k=${old}`)).status, 401, 'the old link is closed');
});

test('top 10 follows the active event, or the last hours when there is none', async () => {
  for (const [id, n] of [['mojito', 5], ['hugo', 3], ['gin-tonic', 1]]) await s.call('POST', '/api/pours', { drinkId: id, count: n }, bar);
  let d = (await get()).json;
  assert.equal(d.top.scope, 'recent');
  assert.deepEqual(d.top.items.map((i) => [i.name, i.count]), [['Mojito', 5], ['Hugo', 3], ['Gin & Tonic', 1]]);
  assert.equal(d.top.total, 9);
  assert.ok(d.top.items[0].emoji);
  const ev = (await s.call('POST', '/api/events', { name: 'Kobberbryllup', drinkIds: [] }, admin)).json;
  await s.call('PUT', '/api/events/active', { id: ev.id }, admin);
  d = (await get()).json;
  assert.equal(d.top.scope, 'event');
  assert.deepEqual(d.top.items, [], 'a new event starts empty');
  assert.equal(d.event.name, 'Kobberbryllup');
  await s.call('POST', '/api/pours', { drinkId: 'hugo', count: 2 }, bar);
  assert.deepEqual((await get()).json.top.items.map((i) => [i.name, i.count]), [['Hugo', 2]]);
});

test('orders that are ready are called out on the screen', async () => {
  await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  const o = (await s.call('POST', '/api/orders', { name: 'Dorte', items: [{ id: 'mojito', qty: 1 }] })).json;
  assert.deepEqual((await get()).json.ready, []);
  await s.call('PUT', `/api/orders/${o.id}`, { status: 'ready' }, bar);
  assert.deepEqual((await get()).json.ready.map((r) => r.name), ['Dorte']);
  await s.call('PUT', `/api/orders/${o.id}`, { status: 'done' }, bar);
  assert.deepEqual((await get()).json.ready, []);
});

test('music: now playing and the Sonos queue', async () => {
  await s.call('PUT', '/api/settings', { sonosHost: '127.0.0.1' }, admin);
  const m = (await get()).json.music;
  assert.equal(m.reachable, true);
  assert.equal(m.title, 'Song B');
  assert.equal(m.state, 'PLAYING');
  assert.deepEqual(m.queue.map((q) => q.title), ['Song B', 'Song C', 'Song D'], 'from the track that is playing');
  assert.equal(m.queueTotal, 4);
});

test('karaoke: the queue is read from Karaoke Eternal with the guest login, played songs are left out', async () => {
  const cfg = await s.call('PUT', '/api/display/config', { ke: { url: `http://127.0.0.1:${ke.server.address().port}`, user: 'tv', pass: 'wrong', room: 1 } }, admin);
  assert.equal(cfg.json.ke.passSet, true);
  assert.ok(!JSON.stringify(cfg.json).includes('wrong'), 'the password never comes back');
  let t = await s.call('POST', '/api/display/test', { what: 'karaoke' }, admin);
  assert.equal(t.status, 502);
  assert.equal(t.json.error, 'ke_login_failed');
  await s.call('PUT', '/api/display/config', { ke: { url: `http://127.0.0.1:${ke.server.address().port}`, user: 'tv', pass: 'secret', room: 1 } }, admin);
  t = await s.call('POST', '/api/display/test', { what: 'karaoke' }, admin);
  assert.equal(t.status, 200, JSON.stringify(t.json));
  assert.equal(t.json.songs, 4);
  // the persistent connection fills in the queue
  let snap;
  for (let i = 0; i < 40; i++) { snap = (await get()).json.karaoke; if (snap.items.length) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(snap.connected, true);
  assert.deepEqual(snap.now && [snap.now.singer, snap.now.title, snap.now.artist], ['Anna', 'Dancing Queen', 'ABBA']);
  assert.deepEqual(snap.items.map((x) => [x.singer, x.title]), [['Bo', 'Bohemian Rhapsody'], ['Cy', 'Mamma Mia']]);
  assert.ok(ke.seen.cookies.every((c) => c === 'keToken=abc123'));
  assert.match(ke.seen.url, /EIO=4&transport=websocket/);
  assert.deepEqual(ke.seen.logins.at(-1), { username: 'tv', password: 'secret', roomId: 1 });
});

test('photos come through PartyHub from the photobooth feed; only images, only safe ids', async () => {
  assert.equal((await s.call('POST', '/api/display/test', { what: 'photos' }, admin)).json.error, 'photobooth_not_configured');
  await s.call('PUT', '/api/display/config', { photobooth: { feed: `http://127.0.0.1:${feed.address().port}/api/display/TOK` } }, admin);
  assert.equal((await s.call('POST', '/api/display/test', { what: 'photos' }, admin)).json.photos, 2);
  const d = (await get()).json;
  assert.deepEqual(d.photos.items.map((p) => p.id), ['p1', 'p2'], '../evil is dropped');
  const img = await s.call('GET', `/api/display/photo/p1?k=${k()}`);
  assert.equal(img.status, 200);
  assert.equal((await s.call('GET', '/api/display/photo/p1')).status, 401);
  assert.notEqual((await s.call('GET', `/api/display/photo/p2?k=${k()}`)).status, 200, 'not an image');
  assert.equal((await s.call('GET', `/api/display/photo/..%2Fevil?k=${k()}`)).status, 404);
});

test('widgets can be switched off, and bad addresses are refused', async () => {
  await s.call('PUT', '/api/display/config', { widgets: { top: true, ready: true, music: false, karaoke: false, photos: false, qr: true } }, admin);
  const d = (await get()).json;
  assert.equal(d.music, null); assert.equal(d.karaoke, null); assert.equal(d.photos, null);
  assert.ok(d.top && d.menuUrl.endsWith('/menu'));
  assert.equal((await s.call('PUT', '/api/display/config', { ke: { url: 'javascript:x', user: 'a', room: 1 } }, admin)).json.error, 'invalid_url');
  assert.equal((await s.call('PUT', '/api/display/config', { photobooth: { feed: 'ftp://x' } }, admin)).json.error, 'invalid_url');
});

test('display profiles: a screen with its own widgets, opened with &p=', async () => {
  const bad = await s.call('PUT', '/api/display/config', { profiles: [{ name: '' }] }, admin);
  assert.equal(bad.json.error, 'invalid_name');
  const r = await s.call('PUT', '/api/display/config', { profiles: [{ name: 'Indgang', widgets: { top: false, music: false, karaoke: false, photos: false, ready: false } }] }, admin);
  assert.equal(r.status, 200);
  const p = r.json.profiles[0];
  assert.equal(p.id, 'indgang');
  assert.match(p.path, /&p=indgang$/);
  const own = (await s.call('GET', `/api/display?k=${k()}&p=indgang`)).json;
  assert.equal(own.widgets.top, false);
  assert.equal(own.widgets.qr, true);
  assert.equal(own.top, null);
  const main = (await s.call('GET', `/api/display?k=${k()}`)).json;
  assert.equal(main.widgets.top, true, 'the main screen is unchanged');
  const unknown = (await s.call('GET', `/api/display?k=${k()}&p=nope`)).json;
  assert.equal(unknown.widgets.top, true, 'an unknown profile falls back to the main screen');
  assert.equal((await s.call('PUT', '/api/display/config', { profiles: Array.from({ length: 7 }, (_, i) => ({ name: `S${i}` })) }, admin)).json.error, 'too_many');
});
