'use strict';

const path = require('node:path');
const pkg = require('../package.json');

function loadConfig(env = process.env) {
  return {
    version: pkg.version,
    gitSha: env.GIT_SHA || 'dev',
    production: env.NODE_ENV === 'production',
    port: Math.min(65535, Math.max(1, parseInt(env.PORT, 10) || 3000)),
    dataDir: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data')),
    adminPassword: env.ADMIN_PASSWORD || '',
    reset2fa: env.RESET_2FA === '1',
    sessionSecret: env.SESSION_SECRET || '',
    publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
    // look up the city of admin login IPs at ipwho.is (only used when Cloudflare gives no city); GEOIP_LOOKUP=0 turns it off
    geoLookup: env.GEOIP_LOOKUP !== '0',
    defaultLang: env.DEFAULT_LANG === 'en' ? 'en' : 'da',
    // addresses of the quick-link buttons on first start (they can be edited later on the Drinks page)
    karaokeUrl: env.KARAOKE_URL || '',
    photoboothUrl: env.PHOTOBOOTH_URL || '',
  };
}

module.exports = { loadConfig };
