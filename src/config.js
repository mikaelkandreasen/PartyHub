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
    // Two-factor sign-in is mandatory for admins in production (an admin without it can only reach the 2FA setup). REQUIRE_2FA=0 opts out.
    require2fa: env.REQUIRE_2FA ? env.REQUIRE_2FA === '1' : env.NODE_ENV === 'production',
    // Cloudflare Access in front of the admin pages: when both are set, the admin sign-in and every admin route also need a valid Access token.
    cfAccessTeam: String(env.CF_ACCESS_TEAM || '').replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    cfAccessAud: env.CF_ACCESS_AUD || '',
    // Everything that is logged (audit log, logins, pours, orders) is deleted after this many days.
    retentionDays: Math.min(3650, Math.max(1, parseInt(env.RETENTION_DAYS, 10) || 150)),
    // an admin session that has been idle this long ends (default 4 hours)
    adminIdleMs: Math.min(7 * 24 * 60, Math.max(5, parseInt(env.ADMIN_IDLE_MIN, 10) || 240)) * 60000,
    backupKeep: Math.min(60, Math.max(1, parseInt(env.BACKUP_KEEP, 10) || 7)),
    // optional off-site copy of every daily backup: the file is PUT to <BACKUP_PUSH_URL>/<file name> (WebDAV, Nextcloud, ...)
    backupPushUrl: (env.BACKUP_PUSH_URL || '').replace(/\/+$/, ''),
    backupPushUser: env.BACKUP_PUSH_USER || '',
    backupPushPass: env.BACKUP_PUSH_PASS || '',
    publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
    // look up the city of admin login IPs at ipwho.is (only used when Cloudflare gives no city); GEOIP_LOOKUP=0 turns it off
    geoLookup: env.GEOIP_LOOKUP !== '0',
    defaultLang: env.DEFAULT_LANG === 'en' ? 'en' : 'da',
    // addresses of the quick-link buttons on first start (they can be edited later on the Drinks page)
    karaokeUrl: env.KARAOKE_URL || '',
    photoboothUrl: env.PHOTOBOOTH_URL || '',
    // online cocktail search on the bar page when nothing in the own drink list matches (TheCocktailDB); COCKTAIL_API=0 turns it off
    cocktailApi: env.COCKTAIL_API === '0' ? '' : (env.COCKTAIL_API || 'https://www.thecocktaildb.com/api/json/v1/1').replace(/\/+$/, ''),
  };
}

module.exports = { loadConfig };
