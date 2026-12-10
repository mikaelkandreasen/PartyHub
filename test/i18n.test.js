'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'public');
const load = (l) => JSON.parse(fs.readFileSync(path.join(dir, 'i18n', `${l}.json`), 'utf8'));

test('English and Danish have exactly the same keys', () => {
  const en = Object.keys(load('en')).sort();
  const da = Object.keys(load('da')).sort();
  assert.deepEqual(da, en);
});

test('every translation key used in pages and scripts exists', () => {
  const en = load('en');
  const files = [
    ...fs.readdirSync(path.join(dir, 'assets')).filter((f) => f.endsWith('.js') && f !== 'qr.js').map((f) => path.join(dir, 'assets', f)),
    ...fs.readdirSync(path.join(dir, 'pages')).map((f) => path.join(dir, 'pages', f)),
  ];
  const missing = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const re of [/\bt\('([a-z0-9_.]+)'/g, /data-(?:i18n|title)(?:-[a-z]+)?="([a-z0-9_.]+)"/g]) {
      for (const m of src.matchAll(re)) if (!(m[1] in en)) missing.push(`${path.basename(f)}: ${m[1]}`);
    }
  }
  // dynamic keys built from a prefix
  for (const k of ['logins.m_password', 'logins.m_password_authenticator', 'logins.m_password_recovery', 'logins.end_logout', 'logins.end_bar',
    'bar.units', 'bar.units_only', 'bar.units_only_short', 'bar.units_menu', 'bar.link_up', 'bar.link_down', 'music.playing', 'music.paused', 'error.twofa_required', 'error.access_required', 'error.wrong_pin', 'error.sonos_unreachable', 'error.sonos_not_configured', 'error.invalid_sonos_host', 'error.invalid_image', 'error.favorite_not_found', 'error.nothing_to_undo', 'error.orders_off', 'error.invalid_table', 'error.too_many_orders', 'error.invalid_order', 'error.drink_unavailable', 'error.order_in_progress', 'error.invalid_status', 'error.invalid_tables', 'error.invalid_qr_url', 'orders.st_new', 'orders.st_preparing', 'orders.st_ready', 'menu.st_new', 'menu.st_preparing', 'menu.st_ready', 'menu.st_done', 'menu.st_cancelled']) if (!(k in en)) missing.push(k);
  assert.deepEqual(missing, []);
});

test('the SAEM brand files are in place', () => {
  for (const f of ['brand/SAEM_logo_reverse.svg', 'brand/SAEM_ikon_navy.svg', 'fonts/SAEM-Hand.woff', 'fonts/SAEM-Normal-Regular.woff', 'fonts/SAEM-Normal-Bold.woff']) {
    assert.ok(fs.existsSync(path.join(dir, f)), f);
  }
  const css = fs.readFileSync(path.join(dir, 'assets', 'style.css'), 'utf8');
  for (const c of ['#0B1F3A', '#C9A66B', '#8A6A2F', '#F7F6F2']) assert.ok(css.includes(c), c);
});
