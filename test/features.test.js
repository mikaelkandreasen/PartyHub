'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start } = require('./helpers');

let s; let admin; let bar;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);

before(async () => {
  s = await start();
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
});
after(() => s.stop());

test('bartender PIN: set, log in, wrong PIN refused, bar token reaches only the bar', async () => {
  assert.equal((await s.call('POST', '/api/bar/login', { pin: '123456' })).json.error, 'no_pin');
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '12' }, admin)).json.error, 'invalid_pin');
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'Anna', pin: 'abcd' }, admin)).json.error, 'invalid_pin');
  const set = await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '482100' }, admin);
  assert.equal(set.status, 201);
  assert.equal((await s.call('GET', '/api/me')).json.pinLogin, true);
  assert.equal((await s.call('POST', '/api/bar/login', { pin: '000000' })).status, 401);
  const ok = await s.call('POST', '/api/bar/login', { pin: '482100' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.name, 'Anna');
  bar = ok.cookies.find((c) => c.startsWith('ph_bar='));
  assert.ok(bar);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).status, 200);
  for (const [m, u] of [['GET', '/api/drinks'], ['GET', '/api/settings'], ['GET', '/api/export'], ['GET', '/api/audit'], ['GET', '/api/events'], ['GET', '/api/kegs'], ['GET', '/api/backups'], ['GET', '/api/bartenders'], ['POST', '/api/bartenders']]) {
    assert.equal((await s.call(m, u, m === 'GET' ? undefined : { name: 'x', pin: '999999' }, bar)).status, 401, `${m} ${u}`);
  }
  assert.equal((await s.call('GET', '/admin', undefined, bar)).status, 302);
  assert.equal((await s.call('POST', '/api/bar/unlock', { pin: '111111' }, bar)).status, 401);
  assert.equal((await s.call('POST', '/api/bar/unlock', { pin: '482100' }, bar)).status, 200);
  const log = (await s.call('GET', '/api/audit', undefined, admin)).json.entries.map((e) => e.action);
  assert.ok(log.includes('bar_login') && log.includes('bar_login_failed') && log.includes('bartender_created'));
});

test('the PIN is not stored in clear text and the lock follows the PIN', async () => {
  const db = s.app.db.prepare('SELECT pin_hash FROM bartenders').get().pin_hash;
  assert.ok(!db.includes('482100'));
  const b = (await s.call('GET', '/api/bar', undefined, bar)).json;
  assert.equal(b.lockMinutes, 5);
  await s.call('PUT', '/api/settings', { lockMinutes: 0 }, admin);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).json.lockMinutes, 0);
  await s.call('PUT', '/api/settings', { lockMinutes: 7 }, admin);
});

test('PIN login is rate limited', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await s.call('POST', '/api/bar/login', { pin: '999999' });
  assert.equal(last.status, 429);
});

test('stock: out-of-stock ingredients grey out the drinks that need them', async () => {
  const before = (await s.call('GET', '/api/bar', undefined, bar)).json.drinks.find((d) => d.id === 'mojito');
  assert.deepEqual(before.missing, []);
  assert.equal((await s.call('PUT', '/api/stock', { key: 'hvid rom', out: true }, bar)).status, 200);
  const after = (await s.call('GET', '/api/bar', undefined, bar)).json.drinks.find((d) => d.id === 'mojito');
  assert.deepEqual(after.missing, ['hvid rom']);
  const items = (await s.call('GET', '/api/stock', undefined, bar)).json.items;
  assert.equal(items.find((i) => i.key === 'hvid rom').out, true);
  assert.ok(!items.some((i) => /(^| )is$/.test(i.key)), 'ice is not a stock item');
  await s.call('PUT', '/api/stock', { key: 'hvid rom', out: false }, bar);
  assert.deepEqual((await s.call('GET', '/api/bar', undefined, bar)).json.drinks.find((d) => d.id === 'mojito').missing, []);
});

test('pour counter: count, undo, reset, statistics', async () => {
  assert.equal((await s.call('POST', '/api/pours', { drinkId: 'nope' }, bar)).status, 404);
  const r1 = await s.call('POST', '/api/pours', { drinkId: 'mojito', count: 3 }, bar);
  assert.equal(r1.json.total, 3);
  assert.equal(r1.json.byDrink.mojito, 3);
  await s.call('POST', '/api/pours', { drinkId: 'gin-tonic' }, bar);
  assert.equal((await s.call('POST', '/api/pours/undo', {}, bar)).json.total, 3);
  const stats = (await s.call('GET', '/api/stats?event=all', undefined, admin)).json;
  assert.equal(stats.total, 3);
  assert.equal(stats.byDrink[0].name, 'Mojito');
  assert.ok(stats.units > 3);
  assert.equal((await s.call('POST', '/api/pours/reset', {}, bar)).json.total, 0);
  assert.equal((await s.call('GET', '/api/stats?event=all', undefined, admin)).json.total, 3, 'history is kept');
});

test('events: drink list, active event, public guest menu', async () => {
  assert.equal((await s.call('POST', '/api/events', { name: '' }, admin)).json.error, 'invalid_name');
  assert.equal((await s.call('POST', '/api/events', { name: 'X', date: '1.1.2026' }, admin)).json.error, 'invalid_date');
  const ev = (await s.call('POST', '/api/events', { name: 'Kobberbryllup', date: '2026-12-12', note: 'Velkommen', drinkIds: ['mojito', 'gin-tonic', 'does-not-exist'] }, admin)).json;
  assert.deepEqual(ev.drinkIds, ['mojito', 'gin-tonic']);
  // without an active event the menu shows every visible drink
  const all = (await s.call('GET', '/api/menu')).json;
  assert.equal(all.event, null);
  assert.ok(all.drinks.length >= 15);
  assert.equal((await s.call('PUT', '/api/events/active', { id: 9999 }, admin)).status, 404);
  assert.equal((await s.call('PUT', '/api/events/active', { id: ev.id }, admin)).json.active, ev.id);
  const menu = (await s.call('GET', '/api/menu')).json;
  assert.equal(menu.event.name, 'Kobberbryllup');
  assert.deepEqual(menu.drinks.map((d) => d.id).sort(), ['gin-tonic', 'mojito']);
  assert.equal(menu.drinks[0].steps, undefined, 'guests never see the method');
  assert.equal(menu.drinks[0].missing, undefined, 'guests never see the stock');
  // pours are attached to the event
  await s.call('POST', '/api/pours', { drinkId: 'mojito' }, bar);
  assert.equal((await s.call('GET', `/api/stats?event=${ev.id}`, undefined, admin)).json.total, 1);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).json.event.name, 'Kobberbryllup');
  assert.equal((await s.call('GET', '/menu')).status, 200);
  const page = await s.call('GET', '/api/events', undefined, admin);
  assert.match(page.json.menuUrl, /\/menu$/);
  assert.equal((await s.call('DELETE', `/api/events/${ev.id}`, undefined, admin)).status, 200);
  assert.equal((await s.call('GET', '/api/menu')).json.event, null, 'deleting the active event clears it');
});

test('drink pictures: upload, serve, validate, remove', async () => {
  assert.equal((await s.call('PUT', '/api/drinks/mojito/image', Buffer.from('not an image at all, just text'), admin, { 'Content-Type': 'image/png' })).json.error, 'invalid_image');
  assert.equal((await s.call('PUT', '/api/drinks/mojito/image', png, admin, { 'Content-Type': 'text/html' })).json.error, 'invalid_image');
  assert.equal((await s.call('PUT', '/api/drinks/nope/image', png, admin, { 'Content-Type': 'image/png' })).status, 404);
  const big = Buffer.concat([png, Buffer.alloc(450 * 1024)]);
  assert.equal((await s.call('PUT', '/api/drinks/mojito/image', big, admin, { 'Content-Type': 'image/png' })).status, 413);
  const up = await s.call('PUT', '/api/drinks/mojito/image', png, admin, { 'Content-Type': 'image/png' });
  assert.equal(up.status, 200);
  assert.match(up.json.image, /^\/img\/mojito\?v=1$/);
  const img = await fetch(`${s.base}/img/mojito`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await s.call('PUT', '/api/drinks/mojito/image', Buffer.from(png), bar, { 'Content-Type': 'image/png' })).status, 401);
  assert.equal((await s.call('DELETE', '/api/drinks/mojito/image', undefined, admin)).json.image, '');
  assert.equal((await fetch(`${s.base}/img/mojito`)).status, 404);
  await s.call('PUT', '/api/drinks/mojito/image', png, admin, { 'Content-Type': 'image/png' });
});

test('kegs: admin sets them up, the bar counts glasses', async () => {
  assert.equal((await s.call('POST', '/api/kegs', { name: '' }, admin)).json.error, 'invalid_name');
  const k = (await s.call('POST', '/api/kegs', { name: 'Pilsner', volumeL: 20, glassCl: 40 }, admin)).json;
  assert.equal(k.glassesTotal, 50);
  assert.equal((await s.call('POST', `/api/kegs/${k.id}/pour`, { delta: 1 }, bar)).json.glassesLeft, 49);
  assert.equal((await s.call('POST', `/api/kegs/${k.id}/pour`, { delta: -1 }, bar)).json.glassesLeft, 50);
  assert.equal((await s.call('POST', `/api/kegs/${k.id}/pour`, { delta: -1 }, bar)).json.poured, 0, 'never below zero');
  await s.call('POST', `/api/kegs/${k.id}/pour`, {}, bar);
  assert.ok((await s.call('POST', `/api/kegs/${k.id}/action`, { action: 'rinse' }, bar)).json.rinsedAt);
  assert.equal((await s.call('POST', `/api/kegs/${k.id}/action`, { action: 'boom' }, bar)).status, 400);
  assert.equal((await s.call('POST', `/api/kegs/${k.id}/action`, { action: 'new' }, bar)).json.poured, 0);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).json.kegs.length, 1);
  assert.equal((await s.call('PUT', `/api/kegs/${k.id}`, { name: 'Pilsner', volumeL: 20, glassCl: 40, active: false }, admin)).json.active, false);
  assert.equal((await s.call('GET', '/api/bar', undefined, bar)).json.kegs.length, 0);
  await s.call('PUT', `/api/kegs/${k.id}`, { name: 'Pilsner', volumeL: 20, glassCl: 40, active: true }, admin);
});

test('link status answers for every quick link', async () => {
  const r = await s.call('GET', '/api/bar/status', undefined, bar);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.links.map((l) => l.label), ['Karaoke', 'Photobooth']);
  assert.ok(r.json.links.every((l) => typeof l.up === 'boolean'));
});

test('scenes: admin edits, the bar can read them', async () => {
  assert.equal((await s.call('PUT', '/api/scenes', { scenes: [{ name: '' }] }, admin)).json.error, 'invalid_scene');
  const r = await s.call('PUT', '/api/scenes', { scenes: [{ name: 'Middag', emoji: '🍽️', favorite: 'Jazz', volume: 25 }, { name: 'Fest', favorite: 'Party', volume: 60 }] }, admin);
  assert.deepEqual(r.json.scenes.map((x) => x.name), ['Middag', 'Fest']);
  assert.equal((await s.call('GET', '/api/scenes', undefined, bar)).json.scenes.length, 2);
  assert.equal((await s.call('PUT', '/api/scenes', { scenes: [] }, bar)).status, 401);
});

test('export and import round trip (with a picture), and bad files are refused', async () => {
  await s.call('PUT', '/api/settings', { lockMinutes: 9, sonosHost: '', sonosMaxVolume: 55 }, admin);
  const ex = await s.call('GET', '/api/export', undefined, admin);
  assert.equal(ex.status, 200);
  const data = JSON.parse(ex.text);
  assert.equal(data.format, 'partyhub-export');
  assert.ok(data.drinks.find((d) => d.id === 'mojito').image.data);
  assert.ok(!ex.text.includes('bar_pin') && !ex.text.includes('totp'), 'no secrets in the export');
  // change things, then restore
  await s.call('DELETE', '/api/drinks/gin-tonic', undefined, admin);
  const imp = await s.call('POST', '/api/import', data, admin);
  assert.equal(imp.status, 200);
  const drinks = (await s.call('GET', '/api/drinks', undefined, admin)).json.drinks;
  assert.ok(drinks.find((d) => d.id === 'gin-tonic'));
  assert.match(drinks.find((d) => d.id === 'mojito').image, /^\/img\/mojito/);
  assert.equal((await s.call('GET', '/api/settings', undefined, admin)).json.sonosMaxVolume, 55);
  assert.equal((await s.call('GET', '/api/scenes', undefined, admin)).json.scenes.length, 2);
  assert.equal((await s.call('POST', '/api/import', { format: 'other' }, admin)).json.error, 'invalid_import');
  const bad = JSON.parse(ex.text); bad.drinks[0].image = { mime: 'image/png', data: Buffer.from('nope nope nope nope').toString('base64') };
  assert.equal((await s.call('POST', '/api/import', bad, admin)).json.error, 'invalid_image');
  assert.ok((await s.call('GET', '/api/drinks', undefined, admin)).json.drinks.length >= 15, 'a refused import changes nothing');
  assert.equal((await s.call('POST', '/api/import', data, bar)).status, 401);
});

test('daily database backup is made and listed, and old ones are pruned', async () => {
  const list = (await s.call('GET', '/api/backups', undefined, admin)).json;
  assert.equal(list.backups.length, 1, 'one copy is made at start');
  const dir = path.join(s.app.cfg.dataDir, 'backups');
  for (let d = 1; d <= 9; d++) fs.writeFileSync(path.join(dir, `partyhub-2020-01-0${d}.db`), 'x');
  const made = await s.call('POST', '/api/backups', {}, admin);
  assert.equal(made.status, 200);
  assert.equal(made.json.backups.length, 7, 'only the newest 7 are kept');
  assert.ok(fs.statSync(path.join(dir, made.json.name)).size > 1000, 'it is a real database copy');
  assert.equal((await s.call('GET', '/api/backups', undefined, bar)).status, 401);
});

test('old audit entries and logins are cleaned up after the retention period', async () => {
  s.app.db.prepare("INSERT INTO audit_log (ts, actor, action) VALUES (?, 'x', 'ancient')").run(Date.now() - 400 * 86400000);
  const s2 = await start({ dataDir: s.app.cfg.dataDir });
  try {
    const rows = s2.app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ancient'").get().n;
    assert.equal(rows, 0);
  } finally { await s2.stop(); }
});

test('the service worker is served from the root with the version in it', async () => {
  const r = await fetch(`${s.base}/sw.js`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('service-worker-allowed'), '/');
  assert.match(await r.text(), /ph-static|const V = '\d+\.\d+\.\d+'/);
});

test('at most twenty draught beers', async () => {
  const before = (await s.call('GET', '/api/kegs', undefined, admin)).json.kegs.length;
  for (let i = before; i < 20; i++) assert.equal((await s.call('POST', '/api/kegs', { name: `Fad ${i}`, volumeL: 20, glassCl: 40 }, admin)).status, 201);
  const r = await s.call('POST', '/api/kegs', { name: 'Fad 21', volumeL: 20, glassCl: 40 }, admin);
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'too_many_kegs');
});

test('seed drinks: unique ids, every drink parses, base spirits are covered', () => {
  const seed = require('../seed.json');
  const ids = seed.drinks.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(seed.drinks.length >= 40);
  const { alcoholStats } = require('../src/ingredients');
  for (const d of seed.drinks) {
    assert.ok(d.ingredients.length && d.steps.length, d.id);
    if (d.category !== 'Alkoholfri') assert.ok(alcoholStats(d.ingredients), `${d.id} has no recognised alcohol`);
  }
  const has = (word) => seed.drinks.filter((d) => d.ingredients.some((l) => new RegExp(`\\b${word}\\b`, 'i').test(l))).length;
  for (const base of ['vodka', 'rom', 'gin']) assert.ok(has(base) >= 8, base);
  assert.ok(seed.drinks.filter((d) => d.ingredients.some((l) => /juice/i.test(l))).length >= 10, 'juice based drinks');
});

test('updating from an older version adds the new classics once and keeps your own drinks', async () => {
  const s2 = await start();
  try {
    const db = s2.app.db;
    db.prepare("DELETE FROM drinks WHERE id IN ('screwdriver','gin-fizz')").run();
    db.prepare("DELETE FROM settings WHERE key = 'seeded_v2'").run();
    db.prepare("UPDATE drinks SET name = 'Min Mojito' WHERE id = 'mojito'").run();
    const dir = s2.app.cfg.dataDir;
    await s2.stop();
    const s3 = await start({ dataDir: dir });
    try {
      const names = Object.fromEntries(s3.app.db.prepare('SELECT id, name FROM drinks').all().map((r) => [r.id, r.name]));
      assert.ok(names.screwdriver && names['gin-fizz'], 'missing classics are added');
      assert.equal(names.mojito, 'Min Mojito', 'edited drinks are left alone');
      s3.app.db.prepare("DELETE FROM drinks WHERE id = 'screwdriver'").run();
    } finally { await s3.stop(); }
    const s4 = await start({ dataDir: dir });
    try { assert.ok(!s4.app.db.prepare("SELECT id FROM drinks WHERE id = 'screwdriver'").get(), 'only once'); } finally { await s4.stop(); }
  } catch (e) { await s2.stop().catch(() => {}); throw e; }
});
