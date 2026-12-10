'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const totp = require('../src/totp');
const { start } = require('./helpers');

let s;
before(async () => { s = await start(); });
after(() => s.stop());

test('totp matches the RFC 6238 test vector and refuses replays', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.code(secret, Math.floor(59000 / 30000)), '287082');
  assert.equal(totp.verify(secret, '287082', { now: 59000 }), 1);
  assert.equal(totp.verify(secret, '287082', { now: 59000, lastStep: 1 }), null);
  assert.equal(totp.verify(secret, '000000', { now: 59000 }), null);
});

test('two-factor: setup, login needs the code, recovery code works once, disable', async () => {
  const l1 = await s.call('POST', '/api/login', { password: 'pw' });
  const admin = l1.cookies.find((c) => c.startsWith('ph_admin='));
  assert.equal((await s.call('GET', '/api/2fa', undefined, admin)).json.enabled, false);
  const setup = await s.call('POST', '/api/2fa/setup', {}, admin);
  assert.match(setup.json.otpauth, /^otpauth:\/\/totp\/PartyHub/);
  assert.equal((await s.call('POST', '/api/2fa/enable', { code: '000000' }, admin)).status, 401);
  const enable = await s.call('POST', '/api/2fa/enable', { code: totp.code(setup.json.secret, Math.floor(Date.now() / 30000)) }, admin);
  assert.equal(enable.status, 200);
  assert.equal(enable.json.recoveryCodes.length, 8);

  // password alone is no longer enough
  const l2 = await s.call('POST', '/api/login', { password: 'pw' });
  assert.equal(l2.json.twofa, true);
  assert.equal(l2.cookies.length, 0, 'no session before the second factor');
  const ticket = l2.json.ticket;
  assert.equal((await s.call('POST', '/api/login/2fa', { ticket, code: '123456' })).status, 401);
  assert.equal((await s.call('POST', '/api/login/2fa', { ticket: 'bad.ticket.value', code: '123456' })).json.error, 'ticket_expired');

  // the step used for enabling cannot be replayed; the next step is accepted
  const next = totp.code(setup.json.secret, Math.floor(Date.now() / 30000) + 1);
  const ok = await s.call('POST', '/api/login/2fa', { ticket, code: next });
  assert.equal(ok.status, 200);
  const session = ok.cookies.find((c) => c.startsWith('ph_admin='));
  assert.equal((await s.call('GET', '/api/logins', undefined, session)).json.logins[0].method, 'password+authenticator');

  // a recovery code works once
  const rc = enable.json.recoveryCodes[0];
  const t2 = (await s.call('POST', '/api/login', { password: 'pw' })).json.ticket;
  const viaRecovery = await s.call('POST', '/api/login/2fa', { ticket: t2, code: rc });
  assert.equal(viaRecovery.status, 200);
  const t3 = (await s.call('POST', '/api/login', { password: 'pw' })).json.ticket;
  assert.equal((await s.call('POST', '/api/login/2fa', { ticket: t3, code: rc })).status, 401);
  assert.equal((await s.call('GET', '/api/2fa', undefined, session)).json.recoveryLeft, 7);

  // turning it off needs the password and a code
  assert.equal((await s.call('POST', '/api/2fa/disable', { password: 'pw', code: '000000' }, session)).status, 401);
  const off = await s.call('POST', '/api/2fa/disable', { password: 'pw', code: enable.json.recoveryCodes[1] }, session);
  assert.equal(off.status, 200);
  assert.equal((await s.call('POST', '/api/login', { password: 'pw' })).json.ok, true);
});
