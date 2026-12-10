'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');
const { agenda } = require('../src/schedule');

const E = (o) => ({ id: 1, kind: 'happy', title: 'Happy hour', note: '', days: [], start: '17:00', end: '19:00', dateFrom: '', dateTo: '', drinkIds: [], active: true, ...o });
const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();   // local time, like the server
// 2026-12-11 is a Friday (getDay 5)

test('a happy hour is on inside its window and off outside it; the next one is announced', () => {
  const e = [E({})];
  assert.equal(agenda(e, at(2026, 12, 11, 16, 59)).active.length, 0);
  assert.equal(agenda(e, at(2026, 12, 11, 16, 59)).upcoming[0].startsAt, at(2026, 12, 11, 17));
  const on = agenda(e, at(2026, 12, 11, 17, 0));
  assert.equal(on.active.length, 1);
  assert.equal(on.active[0].endsAt, at(2026, 12, 11, 19));
  assert.equal(agenda(e, at(2026, 12, 11, 19, 0)).active.length, 0, 'the end is not included');
  assert.equal(agenda(e, at(2026, 12, 11, 19, 0)).upcoming[0].startsAt, at(2026, 12, 12, 17), 'then tomorrow');
});

test('weekdays, date range, switched off and all-day', () => {
  const fri = at(2026, 12, 11, 18);
  assert.equal(agenda([E({ days: [5] })], fri).active.length, 1);
  assert.equal(agenda([E({ days: [1, 2] })], fri).active.length, 0);
  assert.equal(agenda([E({ dateFrom: '2026-12-12' })], fri).active.length, 0);
  assert.equal(agenda([E({ dateTo: '2026-12-10' })], fri).active.length, 0);
  assert.equal(agenda([E({ dateFrom: '2026-12-11', dateTo: '2026-12-11' })], fri).active.length, 1);
  assert.equal(agenda([E({ active: false })], fri).active.length, 0);
  assert.equal(agenda([E({ start: '00:00', end: '00:00' })], at(2026, 12, 11, 3)).active.length, 1, 'equal times = all day');
});

test('a window past midnight belongs to the day it started on', () => {
  const e = [E({ start: '22:00', end: '02:00', days: [5] })];   // Fridays
  assert.equal(agenda(e, at(2026, 12, 11, 23)).active.length, 1);
  assert.equal(agenda(e, at(2026, 12, 12, 1, 30)).active.length, 1, 'Saturday 01:30 is still Friday\'s window');
  assert.equal(agenda(e, at(2026, 12, 12, 2, 0)).active.length, 0);
  assert.equal(agenda(e, at(2026, 12, 12, 23)).active.length, 0, 'Saturday evening is not');
});

let s; let admin;
before(async () => { s = await start(); admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin=')); });
after(() => s.stop());

test('schedule API: admin only, validated, shows up on the bar, the menu and the display', async () => {
  assert.equal((await s.call('GET', '/api/schedule')).status, 401);
  const body = { title: 'Happy hour', note: '2 for 1', start: '00:00', end: '00:00', drinkIds: ['mojito', 'bad id!'] };
  assert.equal((await s.call('POST', '/api/schedule', { ...body, title: '' }, admin)).json.error, 'invalid_name');
  assert.equal((await s.call('POST', '/api/schedule', { ...body, start: '25:00' }, admin)).json.error, 'invalid_time');
  assert.equal((await s.call('POST', '/api/schedule', { ...body, days: [7] }, admin)).json.error, 'invalid_days');
  assert.equal((await s.call('POST', '/api/schedule', { ...body, dateFrom: '2026-12-02', dateTo: '2026-12-01' }, admin)).json.error, 'invalid_date');
  assert.equal((await s.call('POST', '/api/schedule', { ...body, kind: 'boom' }, admin)).json.error, 'invalid_kind');
  const made = await s.call('POST', '/api/schedule', body, admin);
  assert.equal(made.status, 201);
  assert.deepEqual(made.json.drinkIds, ['mojito'], 'unsafe ids dropped');

  const menu = (await s.call('GET', '/api/menu')).json;
  assert.equal(menu.agenda.active[0].title, 'Happy hour');
  assert.deepEqual(menu.agenda.active[0].drinkIds, ['mojito']);
  const bar = (await s.call('GET', '/api/bar', undefined, admin)).json;
  assert.equal(bar.agenda.active[0].note, '2 for 1');

  const upd = await s.call('PUT', `/api/schedule/${made.json.id}`, { ...body, active: false }, admin);
  assert.equal(upd.json.active, false);
  assert.equal((await s.call('GET', '/api/menu')).json.agenda.active.length, 0, 'switched off = gone at once');
  assert.equal((await s.call('PUT', '/api/schedule/999', body, admin)).status, 404);
  assert.equal((await s.call('DELETE', `/api/schedule/${made.json.id}`, undefined, admin)).status, 200);
  assert.equal((await s.call('GET', '/api/schedule', undefined, admin)).json.entries.length, 0);
});

test('at most 50 entries', async () => {
  for (let i = 0; i < 50; i++) assert.equal((await s.call('POST', '/api/schedule', { title: `E${i}`, start: '10:00', end: '11:00' }, admin)).status, 201);
  assert.equal((await s.call('POST', '/api/schedule', { title: 'one more', start: '10:00', end: '11:00' }, admin)).json.error, 'too_many_entries');
});
