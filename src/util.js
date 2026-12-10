'use strict';

const crypto = require('node:crypto');

const token = (bytes = 18) => crypto.randomBytes(bytes).toString('base64url');

function httpError(status, code) {
  const e = new Error(code);
  e.status = status;
  e.code = code;
  return e;
}

// Proxy headers (Cloudflare Tunnel / reverse proxy) are only believed when the TCP peer is a private or
// loopback address, so a request that reaches the app directly cannot fake its IP to dodge rate limits.
// The IP is only used for rate limiting and the audit log, never for authorisation.
function isPrivateAddr(a) {
  const s = String(a || '').replace(/^::ffff:/, '');
  return s === '::1' || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s) || /^f[cd][0-9a-f]{2}:/i.test(s) || /^fe80:/i.test(s);
}

function clientIp(req) {
  if (!isPrivateAddr(req.socket.remoteAddress)) return req.socket.remoteAddress || '';
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a broken cookie */ }
  }
  return out;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = parseInt(req.headers['content-length'] || '0', 10);
    let size = 0;
    let tooBig = declared > limit;
    const chunks = [];
    req.on('data', (c) => {
      if (tooBig) return; // keep draining so the 413 can still be delivered
      size += c.length;
      if (size > limit) { tooBig = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => (tooBig ? reject(httpError(413, 'too_large')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 256 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    throw httpError(400, 'bad_json');
  }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function limiter(limit, windowMs) {
  const m = new Map();
  return {
    blocked(key) {
      const b = m.get(key);
      return !!b && b.reset > Date.now() && b.count >= limit;
    },
    record(key) {
      const now = Date.now();
      if (m.size > 5000) for (const [k, v] of m) if (v.reset <= now) m.delete(k);
      let b = m.get(key);
      if (!b || b.reset <= now) { b = { count: 0, reset: now + windowMs }; m.set(key, b); }
      b.count++;
    },
    reset(key) { m.delete(key); },
  };
}

module.exports = { token, httpError, clientIp, parseCookies, isPrivateAddr, readBody, readJson, sendJson, limiter };
