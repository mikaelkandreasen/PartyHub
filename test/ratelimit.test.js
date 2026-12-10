'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

let s;
before(async () => { s = await start(); });
after(() => s.stop());

test('five wrong passwords lock the login for a while, even with the right password', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await s.call('POST', '/api/login', { password: 'nope' })).status, 401);
  assert.equal((await s.call('POST', '/api/login', { password: 'pw' })).status, 429);
});
