'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

// ---- a pretend Karaoke Eternal: sign-in over HTTP, then socket.io over a WebSocket
const frame = (text) => { const b = Buffer.from(text); const h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); return Buffer.concat([h, b]); };
function bigFrame(text) { const b = Buffer.from(text); const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(b.length), 2); return Buffer.concat([h, b]); }
function pretendKE() {
  const seen = { logins: [], cookies: [], url: '', socks: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/user/login' && req.method === 'POST') {
        const b = JSON.parse(body); seen.logins.push(b);
        if (b.username !== 'tv' || b.password !== 'secret') { res.writeHead(401); return res.end('no'); }
        res.writeHead(200, { 'Set-Cookie': 'keToken=abc123; HttpOnly', 'Content-Type': 'application/json' }); return res.end('{}');
      }
      res.writeHead(404); res.end();
    });
  });
  server.on('upgrade', (req, sock) => {
    seen.cookies.push(req.headers.cookie); seen.url = req.url; seen.socks.push(sock);
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.write(frame('0{"sid":"x","upgrades":[],"pingInterval":25000,"pingTimeout":20000}'));
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 2) {
        let len = buf[1] & 127; let off = 2;
        if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
        const end = off + 4 + len;
        if (buf.length < end) return;
        const mask = buf.subarray(off, off + 4);
        const data = Buffer.from(buf.subarray(off + 4, end)).map((v, i) => v ^ mask[i % 4]).toString();
        buf = buf.subarray(end);
        if ((buf.length === 0) && data === '40') {
          sock.write(frame('40{"sid":"y"}'));
          const action = (type, payload) => `42${JSON.stringify(['action', { type, payload }])}`;
          sock.write(bigFrame(action('library/PUSH', { artists: { entities: { 1: { artistId: 1, name: 'ABBA' }, 2: { artistId: 2, name: 'Queen' } } }, songs: { entities: { 10: { songId: 10, title: 'Dancing Queen', artistId: 1 }, 11: { songId: 11, title: 'Bohemian Rhapsody', artistId: 2 }, 12: { songId: 12, title: 'Mamma Mia', artistId: 1 }, 13: { songId: 13, title: 'Old Song', artistId: 2 } } } })));
          sock.write(bigFrame(action('queue/PUSH', { result: [1, 2, 3, 4], entities: { 1: { queueId: 1, songId: 13, userDisplayName: 'Old' }, 2: { queueId: 2, songId: 10, userDisplayName: 'Anna' }, 3: { queueId: 3, songId: 11, userDisplayName: 'Bo' }, 4: { queueId: 4, songId: 12, userDisplayName: 'Cy' } } })));
          sock.write(frame(action('status/PLAYER_STATUS', { queueId: 2, historyJSON: '[1]', isPlaying: true })));
        }
      }
    });
    sock.on('error', () => {});
  });
  return { server, seen };
}

// ---- a pretend Sonos speaker with a queue
function pretendSonos() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const act = (String(req.headers.soapaction || '').split('#')[1] || '').replace(/"/g, '');
      const wrap = (inner) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${inner}</s:Body></s:Envelope>`;
      const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      let out = '';
      if (act === 'GetZoneGroupState') {
        const st = '<ZoneGroups><ZoneGroup Coordinator="RINCON_1"><ZoneGroupMember UUID="RINCON_1" Location="http://127.0.0.1:1400/xml/device_description.xml" ZoneName="Stue"/></ZoneGroup></ZoneGroups>';
        out = `<ZoneGroupState>${esc(st)}</ZoneGroupState>`;
      } else if (act === 'GetTransportInfo') out = '<CurrentTransportState>PLAYING</CurrentTransportState>';
      else if (act === 'GetPositionInfo') out = `<Track>2</Track><TrackMetaData>${esc('<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"><item><dc:title>Song B</dc:title><dc:creator>Artist B</dc:creator></item></DIDL-Lite>')}</TrackMetaData>`;
      else if (act === 'GetGroupVolume') out = '<CurrentVolume>40</CurrentVolume>';
      else if (act === 'Browse' && /Q:0/.test(body)) {
        const item = (t, a) => `<item><dc:title>${t}</dc:title><dc:creator>${a}</dc:creator></item>`;
        out = `<Result>${esc(`<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/">${item('Song A', 'Artist A')}${item('Song B', 'Artist B')}${item('Song C', 'Artist C')}${item('Song D', 'Artist D')}</DIDL-Lite>`)}</Result>`;
      }
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(wrap(`<u:${act}Response>${out}</u:${act}Response>`));
    });
  });
  return server;
}

module.exports = { pretendKE, pretendSonos };
