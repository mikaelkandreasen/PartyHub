'use strict';

// Optional second lock on the admin side: Cloudflare Access puts a signed token (Cf-Access-Jwt-Assertion) on every
// request it lets through. When CF_ACCESS_TEAM and CF_ACCESS_AUD are set, the admin sign-in and all admin routes
// refuse requests without a valid token, even if someone reaches the app around Cloudflare.

const crypto = require('node:crypto');

const b64 = (s) => Buffer.from(s, 'base64url');

function makeCfAccess(cfg) {
  if (!cfg.cfAccessTeam || !cfg.cfAccessAud) return null;
  const iss = `https://${cfg.cfAccessTeam}`;
  let cache = { at: 0, keys: [] };

  async function keys() {
    if (cfg.cfAccessKeys) return cfg.cfAccessKeys; // tests
    if (Date.now() - cache.at < 3600e3 && cache.keys.length) return cache.keys;
    const r = await fetch(`${iss}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('certs');
    cache = { at: Date.now(), keys: (await r.json()).keys || [] };
    return cache.keys;
  }

  async function check(req) {
    const token = String(req.headers['cf-access-jwt-assertion'] || '');
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    try {
      const header = JSON.parse(b64(parts[0]).toString());
      const payload = JSON.parse(b64(parts[1]).toString());
      if (header.alg !== 'RS256') return false;
      if (payload.iss !== iss) return false;
      const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (!aud.includes(cfg.cfAccessAud)) return false;
      if (!(Number(payload.exp) * 1000 > Date.now())) return false;
      const jwk = (await keys()).find((k) => k.kid === header.kid);
      if (!jwk) return false;
      return crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64(parts[2]));
    } catch {
      return false;
    }
  }

  return { check };
}

module.exports = { makeCfAccess };
