'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/server');

// Starts the app on a random port with a fresh data directory.
async function start(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-'));
  const app = createApp({ dataDir: dir, adminPassword: 'pw', sessionSecret: 's', geoLookup: false, monitorIntervalMs: 0, ...overrides });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, url, body, cookie, headers = {}) => {
    const res = await fetch(base + url, {
      method, redirect: 'manual',
      headers: { ...(body !== undefined && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    const cookies = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]);
    return { status: res.status, json, text, cookies, location: res.headers.get('location') };
  };
  return { app, base, call, stop: () => app.close() };
}

module.exports = { start };
