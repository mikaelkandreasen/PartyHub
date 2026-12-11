'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

let s; let admin;
const login = async (pin) => { const r = await s.call('POST', '/api/bar/login', { pin }); return { r, cookie: (r.cookies || []).find((c) => c.startsWith('ph_bar=')) }; };

before(async () => {
  s = await start();
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
});
after(() => s.stop());

test('each bartender has an own PIN; PINs and names are unique', async () => {
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '111111' }, admin)).status, 201);
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'Bo', pin: '222222' }, admin)).status, 201);
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'Cy', pin: '111111' }, admin)).json.error, 'pin_in_use');
  assert.equal((await s.call('POST', '/api/bartenders', { name: 'anna', pin: '333333' }, admin)).json.error, 'name_in_use');
  assert.equal((await s.call('POST', '/api/bartenders', { name: '', pin: '333333' }, admin)).json.error, 'invalid_name');
  const list = (await s.call('GET', '/api/bartenders', undefined, admin)).json.bartenders;
  assert.deepEqual(list.map((b) => b.name), ['Anna', 'Bo']);
  assert.ok(!JSON.stringify(list).includes('pin'), 'the list never shows PINs or hashes');
});

test('drinks are counted on the bartender who logged in, and shown in the statistics', async () => {
  const a = await login('111111'); const b = await login('222222');
  assert.equal(a.r.json.name, 'Anna');
  assert.equal((await s.call('GET', '/api/bar', undefined, a.cookie)).json.bartender, 'Anna');
  await s.call('POST', '/api/pours', { drinkId: 'mojito', count: 2 }, a.cookie);
  await s.call('POST', '/api/pours', { drinkId: 'hugo' }, b.cookie);
  const st = (await s.call('GET', '/api/stats?event=all', undefined, admin)).json;
  assert.deepEqual(st.byBartender.map((x) => [x.name, x.count]), [['Anna', 2], ['Bo', 1]]);
});

test('unlocking with another PIN switches to that bartender', async () => {
  const a = await login('111111');
  const u = await s.call('POST', '/api/bar/unlock', { pin: '222222' }, a.cookie);
  assert.equal(u.status, 200);
  assert.equal(u.json.name, 'Bo');
  const switched = u.cookies.find((c) => c.startsWith('ph_bar='));
  assert.equal((await s.call('GET', '/api/bar', undefined, switched)).json.bartender, 'Bo');
});

test('a bartender who is switched off or deleted is out at once', async () => {
  const b = await login('222222');
  const id = (await s.call('GET', '/api/bartenders', undefined, admin)).json.bartenders.find((x) => x.name === 'Bo').id;
  assert.equal((await s.call('GET', '/api/bar', undefined, b.cookie)).status, 200);
  assert.equal((await s.call('PUT', `/api/bartenders/${id}`, { active: false }, admin)).json.active, false);
  assert.equal((await s.call('GET', '/api/bar', undefined, b.cookie)).status, 401, 'the old session stops');
  assert.equal((await login('222222')).r.status, 401, 'and the PIN no longer works');
  await s.call('PUT', `/api/bartenders/${id}`, { active: true, pin: '444444' }, admin);
  assert.equal((await login('444444')).r.status, 200);
  assert.equal((await login('222222')).r.status, 401, 'the PIN was changed');
  await s.call('DELETE', `/api/bartenders/${id}`, undefined, admin);
  assert.equal((await s.call('GET', '/api/bar', undefined, (await login('444444')).cookie)).status, 401);
});

test('a PIN from before 0.5 becomes the bartender "Bartender"', async () => {
  const s2 = await start();
  try {
    const hash = (await (async () => { const crypto = require('node:crypto'); const salt = crypto.randomBytes(16); return `${salt.toString('hex')}:${crypto.scryptSync('567890', salt, 32).toString('hex')}`; })());
    s2.app.db.prepare("INSERT INTO settings (key, value) VALUES ('bar_pin', ?)").run(hash);
    const dir = s2.app.cfg.dataDir;
    await s2.stop();
    const s3 = await start({ dataDir: dir });
    try {
      const r = await s3.call('POST', '/api/bar/login', { pin: '567890' });
      assert.equal(r.status, 200);
      assert.equal(r.json.name, 'Bartender');
      assert.equal(s3.app.db.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'bar_pin'").get().n, 0);
    } finally { await s3.stop(); }
  } catch (e) { try { await s2.stop(); } catch { /* already stopped */ } throw e; }
});

test('restore: a chosen copy replaces the data, a safety copy is made, sign-in secrets stay', async () => {
  const sr = await start();
  try {
    const ad = (await sr.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
    await sr.call('PUT', '/api/tables', { tables: ['Bord 1', 'Bord 2'] }, ad);
    await sr.call('POST', '/api/bartenders', { name: 'Anna', pin: '111111' }, ad);
    const made = await sr.call('POST', '/api/backups', {}, ad);
    assert.equal(made.status, 200);
    const name = made.json.name;
    // change things after the copy
    await sr.call('PUT', '/api/tables', { tables: ['X'] }, ad);
    await sr.call('POST', '/api/bartenders', { name: 'Bo', pin: '222222' }, ad);
    const secret = "INSERT OR REPLACE INTO settings (key, value) VALUES ('totp_secret', 'keepme')";
    sr.app.db.exec(secret);
    assert.equal((await sr.call('POST', `/api/backups/${name}/restore`, {}, ad)).json.error, 'confirm_required');
    assert.equal((await sr.call('POST', '/api/backups/..%2F..%2Fetc%2Fpasswd/restore', { confirm: true }, ad)).status, 404);
    assert.equal((await sr.call('POST', '/api/backups/nope.db/restore', { confirm: true }, ad)).status, 404);
    const r = await sr.call('POST', `/api/backups/${name}/restore`, { confirm: true }, ad);
    assert.equal(r.status, 200);
    assert.match(r.json.safetyCopy, /^before-restore-\d{8}-\d{9}\.db$/);
    assert.deepEqual((await sr.call('GET', '/api/tables', undefined, ad)).json.tables, ['Bord 1', 'Bord 2']);
    assert.deepEqual((await sr.call('GET', '/api/bartenders', undefined, ad)).json.bartenders.map((b) => b.name), ['Anna']);
    assert.equal(sr.app.db.prepare("SELECT value FROM settings WHERE key = 'totp_secret'").get().value, 'keepme', 'two-factor secret untouched');
    assert.ok(r.json.backups.some((b) => b.name === r.json.safetyCopy && b.safety), 'the safety copy is listed');
    // the way back works too
    const back = await sr.call('POST', `/api/backups/${r.json.safetyCopy}/restore`, { confirm: true }, ad);
    assert.equal(back.status, 200);
    assert.deepEqual((await sr.call('GET', '/api/tables', undefined, ad)).json.tables, ['X']);
    const dl = await sr.call('GET', `/api/backups/${name}`, undefined, ad);
    assert.equal(dl.status, 200);
    assert.equal((await sr.call('GET', `/api/backups/${name}`)).status, 401);
  } finally { await sr.stop(); }
});

test('restore refuses a damaged file', async () => {
  const sr = await start();
  try {
    const ad = (await sr.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
    const fs = require('node:fs'); const path = require('node:path');
    fs.mkdirSync(path.join(sr.app.cfg.dataDir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(sr.app.cfg.dataDir, 'backups', 'partyhub-2020-01-01.db'), 'this is not a database');
    const r = await sr.call('POST', '/api/backups/partyhub-2020-01-01.db/restore', { confirm: true }, ad);
    assert.notEqual(r.status, 200);
    assert.ok((await sr.call('GET', '/api/drinks', undefined, ad)).json.drinks.length > 0, 'data is intact');
  } finally { await sr.stop(); }
});
