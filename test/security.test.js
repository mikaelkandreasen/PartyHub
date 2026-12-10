'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const totp = require('../src/totp');
const { createApp } = require('../src/server');
const { start } = require('./helpers');

test('production refuses to start without a fixed session secret', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-'));
  assert.throws(() => createApp({ dataDir, production: true, adminPassword: 'pw', sessionSecret: '' }), /SESSION_SECRET/);
  assert.throws(() => createApp({ dataDir, production: true, adminPassword: 'pw', sessionSecret: 'short' }), /SESSION_SECRET/);
  const app = createApp({ dataDir, production: true, adminPassword: 'pw', sessionSecret: 'a'.repeat(32), geoLookup: false });
  return app.close();
});

test('mandatory two-factor: until it is set up an admin can only reach the setup', async () => {
  const s = await start({ require2fa: true });
  try {
    const admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
    assert.equal((await s.call('GET', '/api/me', undefined, admin)).json.twofaMissing, true);
    for (const u of ['/api/drinks', '/api/settings', '/api/export', '/api/audit']) {
      const r = await s.call('GET', u, undefined, admin);
      assert.equal(r.status, 403, u);
      assert.equal(r.json.error, 'twofa_required');
    }
    const page = await s.call('GET', '/admin', undefined, admin);
    assert.equal(page.status, 302);
    assert.equal(page.location, '/about?setup2fa=1#twofa');
    assert.equal((await s.call('GET', '/about', undefined, admin)).status, 200);
    const setup = await s.call('POST', '/api/2fa/setup', {}, admin);
    assert.equal(setup.status, 200);
    const en = await s.call('POST', '/api/2fa/enable', { code: totp.code(setup.json.secret, Math.floor(Date.now() / 30000)) }, admin);
    assert.equal(en.status, 200);
    assert.equal((await s.call('GET', '/api/drinks', undefined, admin)).status, 200);
    assert.equal((await s.call('GET', '/api/me', undefined, admin)).json.twofaMissing, false);
    // the bar view never needed it
    const bar = (await s.call('GET', '/bar', undefined, admin)).cookies.find((c) => c.startsWith('ph_bar='));
    assert.equal((await s.call('GET', '/api/bar', undefined, bar)).status, 200);
  } finally { await s.stop(); }
});

test('Cloudflare Access: admin sign-in and admin routes need a valid Access token', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
  const team = 'saem.cloudflareaccess.com';
  const token = (over = {}, key = privateKey) => {
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b({ alg: 'RS256', kid: 'k1' });
    const body = b({ iss: `https://${team}`, aud: ['AUD123'], exp: Math.floor(Date.now() / 1000) + 600, ...over });
    return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
  };
  const s = await start({ cfAccessTeam: team, cfAccessAud: 'AUD123', cfAccessKeys: [jwk] });
  try {
    const good = { 'Cf-Access-Jwt-Assertion': token(), 'cf-ray': 'abc123' };
    const viaCf = { 'cf-ray': 'abc123' };
    assert.equal((await s.call('POST', '/api/login', { password: 'pw' }, undefined, viaCf)).status, 403, 'no token');
    assert.equal((await s.call('POST', '/api/login', { password: 'pw' }, undefined, { ...viaCf, 'Cf-Access-Jwt-Assertion': token({ aud: ['OTHER'] }) })).status, 403, 'wrong audience');
    assert.equal((await s.call('POST', '/api/login', { password: 'pw' }, undefined, { ...viaCf, 'Cf-Access-Jwt-Assertion': token({ exp: 1 }) })).status, 403, 'expired');
    assert.equal((await s.call('POST', '/api/login', { password: 'pw' }, undefined, { ...viaCf, 'Cf-Access-Jwt-Assertion': token({ iss: 'https://evil.example' }) })).status, 403, 'wrong issuer');
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    assert.equal((await s.call('POST', '/api/login', { password: 'pw' }, undefined, { ...viaCf, 'Cf-Access-Jwt-Assertion': token({}, other) })).status, 403, 'forged signature');
    const login = await s.call('POST', '/api/login', { password: 'pw' }, undefined, good);
    assert.equal(login.status, 200);
    const admin = login.cookies.find((c) => c.startsWith('ph_admin='));
    assert.equal((await s.call('GET', '/api/drinks', undefined, admin, viaCf)).status, 403, 'a stolen cookie alone is not enough');
    assert.equal((await s.call('GET', '/api/drinks', undefined, admin, good)).status, 200);
    // straight from the LAN (no Cloudflare in between) the password and two-factor are the lock
    assert.equal((await s.call('GET', '/api/drinks', undefined, admin)).status, 200);
    // guests and the bar are not behind Access
    assert.equal((await s.call('GET', '/api/menu')).status, 200);
    assert.equal((await s.call('GET', '/healthz')).status, 200);
  } finally { await s.stop(); }
});
