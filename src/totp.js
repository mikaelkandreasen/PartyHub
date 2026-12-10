'use strict';

// TOTP (RFC 6238) for authenticator apps: 6 digits, 30 s steps, HMAC-SHA1. No dependencies.
const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  let bits = 0; let value = 0; const out = [];
  for (const ch of String(str).toUpperCase().replace(/[\s=-]/g, '')) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const newSecret = () => base32Encode(crypto.randomBytes(20));

function code(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

// Returns the time step that matched (so the caller can refuse to accept it twice), or null.
function verify(secret, candidate, { now = Date.now(), lastStep = 0, window = 1 } = {}) {
  const c = String(candidate ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = Math.floor(now / 30000);
  let hit = null;
  for (let d = -window; d <= window; d++) {
    const step = cur + d;
    const want = Buffer.from(code(secret, step));
    if (crypto.timingSafeEqual(want, Buffer.from(c)) && step > lastStep) hit = step;
  }
  return hit;
}

const otpauth = (secret, account, issuer) => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

// Recovery codes: shown once, only their hashes are stored, each works once.
const newRecoveryCodes = (n = 8) => Array.from({ length: n }, () => {
  const raw = crypto.randomBytes(5).toString('hex');
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
});
const hashRecovery = (c) => crypto.createHash('sha256').update(String(c).toLowerCase().replace(/[^a-f0-9]/g, '')).digest('hex');

module.exports = { base32Encode, base32Decode, newSecret, code, verify, otpauth, newRecoveryCodes, hashRecovery };
