'use strict';

const crypto = require('node:crypto');

const COOKIE = 'ph_admin';
const BAR_COOKIE = 'ph_bar';
const TTL_MS = 12 * 3600 * 1000;
const BAR_TTL_MS = 8 * 3600 * 1000;

function makeAuth({ adminPassword, sessionSecret }, getBarEpoch = () => 0) {
  const secret = sessionSecret || crypto.randomBytes(32).toString('hex');
  const pwDigest = crypto.createHash('sha256').update(adminPassword).digest();

  const sign = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');
  const sigOk = (sig, want) => sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  const flags = (ttlMs, secure) => ['Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${ttlMs / 1000}`, ...(secure ? ['Secure'] : [])];

  function checkPassword(candidate) {
    const d = crypto.createHash('sha256').update(String(candidate ?? '')).digest();
    return crypto.timingSafeEqual(d, pwDigest);
  }

  // The cookie carries a random session id so every login can be recorded and followed (admin_logins table).
  const newSid = () => crypto.randomBytes(9).toString('base64url');
  function issue(sid = newSid()) {
    const body = `${sid}.${Date.now() + TTL_MS}`;
    return `${body}.${sign(`admin:${body}`)}`;
  }

  // Returns the session id of a valid cookie, otherwise null.
  function verify(value) {
    const parts = String(value || '').split('.');
    if (parts.length !== 3) return null;
    const [sid, exp, sig] = parts;
    if (!sigOk(sig, sign(`admin:${sid}.${exp}`))) return null;
    return Number(exp) > Date.now() ? sid : null;
  }

  function cookieHeader(value, secure) {
    const f = flags(value ? TTL_MS : 0, secure);
    return `${COOKIE}=${value || ''}; ${f.join('; ')}`;
  }

  // Bar token: lets a kiosk browser run the bar view only, never the admin pages.
  // The token names the bartender (0 = the admin's kiosk) and the epoch (raised to sign everybody out): bar.<id>.<epoch>.<expires>.<signature>
  function issueBar(id = 0) {
    const body = `bar.${Number(id) || 0}.${getBarEpoch()}.${Date.now() + BAR_TTL_MS}`;
    return `${body}.${sign(`bar:${body}`)}`;
  }
  // Returns the bartender id (0 = admin kiosk), or null when the token is missing, forged or expired.
  function verifyBar(value) {
    const parts = String(value || '').split('.');
    if (parts.length !== 5 || parts[0] !== 'bar') return null;
    const [, id, epoch, exp, sig] = parts;
    if (!/^\d{1,9}$/.test(id) || !/^\d{1,15}$/.test(epoch) || Number(epoch) !== Number(getBarEpoch())) return null;
    return sigOk(sig, sign(`bar:bar.${id}.${epoch}.${exp}`)) && Number(exp) > Date.now() ? Number(id) : null;
  }
  function barCookieHeader(value, secure) {
    const f = flags(value ? BAR_TTL_MS : 0, secure);
    return `${BAR_COOKIE}=${value || ''}; ${f.join('; ')}`;
  }

  // Step-1 ticket (password accepted, second factor still missing): 5 minutes, one random id per ticket.
  function issueTicket() {
    const body = `${crypto.randomBytes(9).toString('base64url')}.${Date.now() + 5 * 60 * 1000}`;
    return `${body}.${sign(`2fa:${body}`)}`;
  }
  function verifyTicket(value) {
    const parts = String(value || '').split('.');
    if (parts.length !== 3) return null;
    const [id, exp, sig] = parts;
    if (!sigOk(sig, sign(`2fa:${id}.${exp}`))) return null;
    return Number(exp) > Date.now() ? id : null;
  }

  return { newSid, issueTicket, verifyTicket, COOKIE, BAR_COOKIE, checkPassword, issue, verify, cookieHeader, issueBar, verifyBar, barCookieHeader };
}

module.exports = { makeAuth };
