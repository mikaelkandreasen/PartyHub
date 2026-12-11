'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');
const { parseIngredient } = require('../src/ingredients');
const seed = require('../seed.json');

let s; let admin; let bar; let key; let ml;
before(async () => {
  s = await start({});
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
  await s.call('POST', '/api/bartenders', { name: 'Anna', pin: '135790' }, admin);
  await s.call('POST', '/api/bartenders', { name: 'Bo', pin: '246802' }, admin);
  bar = (await s.call('POST', '/api/bar/login', { pin: '135790' })).cookies.find((c) => c.startsWith('ph_bar='));
  const mojito = (seed.drinks || seed).find((d) => d.id === 'mojito' || /mojito/i.test(d.name));
  const p = mojito.ingredients.map(parseIngredient).find((x) => !x.basic && x.ml);
  key = p.key; ml = p.ml;
  s.drink = mojito.id || 'mojito';
});
after(() => s.stop());

const item = async () => (await s.call('GET', '/api/inventory', undefined, bar)).json.items.find((x) => x.key === key);

test('inventory: only the admin changes it; the bar can read it', async () => {
  assert.equal((await s.call('PUT', '/api/inventory', { key, ml: 1000 }, bar)).status, 401);
  assert.equal((await s.call('GET', '/api/inventory')).status, 401);
  const r = await s.call('PUT', '/api/inventory', { key, ml: 1000, lowMl: ml * 2 }, admin);
  assert.equal(r.status, 200);
  const it = await item();
  assert.equal(it.tracked, true);
  assert.equal(it.ml, 1000);
  assert.ok(it.drinks >= 1);
});

test('a made drink takes its ingredients from the stock; undo gives them back', async () => {
  await s.call('POST', '/api/pours', { drinkId: s.drink, count: 2 }, bar);
  assert.equal((await item()).ml, 1000 - 2 * ml);
  await s.call('POST', '/api/pours/undo', {}, bar);
  assert.equal((await item()).ml, 1000 - ml);
});

test('running out marks the ingredient out by itself, raises an alarm, and restocking brings it back', async () => {
  await s.call('PUT', '/api/inventory', { key, ml: ml }, admin);
  await s.call('POST', '/api/pours', { drinkId: s.drink, count: 1 }, bar);
  const it = await item();
  assert.equal(it.ml, 0);
  assert.equal(it.out, true);
  const menu = (await s.call('GET', '/api/menu')).json;
  assert.equal(menu.drinks.find((d) => d.id === s.drink).available, false);
  await s.call('PUT', '/api/inventory', { key, add: 500 }, admin);
  const back = await item();
  assert.equal(back.ml, 500);
  assert.equal(back.out, false);
  await s.call('PUT', '/api/inventory', { key, track: false }, admin);
  assert.equal((await item()).tracked, false);
  await s.call('POST', '/api/pours', { drinkId: s.drink, count: 1 }, bar);
  assert.equal((await item()).ml, null, 'untracked ingredients are not counted');
});

test('low stock shows as an alarm', async () => {
  await s.call('PUT', '/api/inventory', { key, ml: ml * 2, lowMl: ml * 3 }, admin);
  await s.call('POST', '/api/monitor/check', {}, admin);
  const al = (await s.call('GET', '/api/alerts', undefined, bar)).json;
  assert.ok(JSON.stringify(al).includes(key));
});

test('order notes and claiming', async () => {
  await s.call('PUT', '/api/settings', { ordersEnabled: true }, admin);
  const o = (await s.call('POST', '/api/orders', { name: 'Dorte', note: 'uden is, tak', items: [{ id: s.drink, qty: 1 }] })).json;
  const list = async (c) => (await s.call('GET', '/api/orders', undefined, c)).json.orders.find((x) => x.id === o.id);
  assert.equal((await list(bar)).note, 'uden is, tak');
  const bo = (await s.call('POST', '/api/bar/login', { pin: '246802' })).cookies.find((c) => c.startsWith('ph_bar='));
  assert.equal((await s.call('POST', `/api/orders/${o.id}/claim`, {}, bar)).status, 200);
  assert.equal((await list(bo)).claimedBy, 'Anna');
  assert.equal((await s.call('POST', `/api/orders/${o.id}/claim`, {}, bo)).json.error, 'already_claimed');
  assert.equal((await s.call('POST', `/api/orders/${o.id}/claim`, {}, admin)).status, 200, 'admin can take over');
  assert.equal((await list(bar)).claimedBy, 'Admin');
  // starting an unclaimed order claims it
  const o2 = (await s.call('POST', '/api/orders', { name: 'Ida', items: [{ id: s.drink, qty: 1 }] })).json;
  await s.call('PUT', `/api/orders/${o2.id}`, { status: 'preparing' }, bo);
  assert.equal((await s.call('GET', '/api/orders', undefined, bo)).json.orders.find((x) => x.id === o2.id).claimedBy, 'Bo');
  // a finished order deducts stock once
  await s.call('PUT', '/api/inventory', { key, ml: 1000 }, admin);
  await s.call('PUT', `/api/orders/${o2.id}`, { status: 'ready' }, bo);
  assert.equal((await item()).ml, 1000 - ml);
});

test('shopping list: low and out ingredients, and usage per event', async () => {
  await s.call('PUT', '/api/inventory', { key, ml: 0 }, admin);
  const d = (await s.call('GET', '/api/shopping?event=all', undefined, admin)).json;
  assert.ok(d.low.some((l) => l.key === key && l.ml === 0));
  assert.ok(d.usage.some((u) => u.key === key && u.usedMl > 0));
  assert.equal((await s.call('GET', '/api/shopping', undefined, bar)).status, 401);
  const none = (await s.call('GET', '/api/shopping?event=99999', undefined, admin)).json;
  assert.deepEqual(none.usage, []);
  assert.ok(Array.isArray(none.kegs));
});

test('a drink saved offline arrives later with its own time, and a retry is not counted twice', async () => {
  const before = (await s.call('GET', '/api/bar', undefined, bar)).json.counters.total;
  const at = Date.now() - 20 * 60000;
  const a = await s.call('POST', '/api/pours', { drinkId: s.drink, count: 2, nonce: 'abcdef123456', at }, bar);
  assert.equal(a.json.total, before + 2);
  const again = await s.call('POST', '/api/pours', { drinkId: s.drink, count: 2, nonce: 'abcdef123456', at }, bar);
  assert.equal(again.json.total, before + 2, 'same key: not counted again');
  assert.equal(again.json.duplicate, true);
  const r = s.app.db.prepare("SELECT ts FROM pours WHERE nonce = 'abcdef123456'").get();
  assert.ok(Math.abs(r.ts - at) < 5);
  const future = await s.call('POST', '/api/pours', { drinkId: s.drink, count: 1, nonce: 'zzzzzzzz9999', at: Date.now() + 3600000 }, bar);
  assert.equal(future.status, 200);
  assert.ok(s.app.db.prepare("SELECT ts FROM pours WHERE nonce = 'zzzzzzzz9999'").get().ts <= Date.now() + 1000, 'a time in the future is ignored');
});
