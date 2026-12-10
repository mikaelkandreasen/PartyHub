'use strict';

// A small read-only client for Karaoke Eternal. It signs in with a normal KE account (use one with the "guest" or
// a plain user role, not an admin), opens the same socket.io connection the KE web app uses, and keeps the room's
// queue, the song titles and the player status in memory. It never sends anything to KE except the sign-in.
// socket.io v4 over a plain WebSocket: "0{..}" open, "40" connect, "2"/"3" ping/pong, "42[..]" events.

const QUEUE_PUSH = 'queue/PUSH';
const LIBRARY_PUSH = 'library/PUSH';
const PLAYER_STATUS = 'status/PLAYER_STATUS';
const PLAYER_LEAVE = 'status/PLAYER_LEAVE';
const AUTH_ERROR = 'user/SOCKET_AUTH_ERROR';

class KaraokeError extends Error {}

class KaraokeClient {
  constructor(opts = {}) {
    this.opts = opts;          // { url, user, pass, roomId }
    this.ws = null;
    this.timer = null;
    this.stopped = true;
    this.delay = 3000;
    this.connected = false;
    this.error = '';
    this.queue = null;         // { result: [ids], entities: {id: {userDisplayName, songId}} }
    this.songs = {};           // songId -> { title, artistId }
    this.artists = {};         // artistId -> name
    this.player = null;        // { queueId, historyJSON, isPlaying }
    this.waiters = [];
  }

  get configured() { return !!(this.opts.url && this.opts.user && this.opts.pass && this.opts.roomId); }

  configure(opts) { this.stop(); this.opts = opts; this.queue = null; this.player = null; if (this.configured) this.start(); }

  start() {
    this.stopped = false;
    if (!this.configured) return;
    this.connect().catch((e) => { this.error = e.message; try { if (this.ws) { this.ws.onclose = null; this.ws.close(); } } catch { /* closed */ } this.ws = null; this.schedule(); });
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    try { if (this.ws) { this.ws.onclose = null; this.ws.close(); } } catch { /* already closed */ }
    this.ws = null;
    this.connected = false;
  }

  schedule() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.start(), this.delay);
    if (this.timer.unref) this.timer.unref();
    this.delay = Math.min(60000, this.delay * 2);
  }

  async login() {
    const base = String(this.opts.url).replace(/\/+$/, '');
    let res;
    try {
      res = await fetch(`${base}/api/user/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(6000),
        body: JSON.stringify({ username: this.opts.user, password: this.opts.pass, roomId: Number(this.opts.roomId) }),
      });
    } catch { throw new KaraokeError('ke_unreachable'); }
    if (res.status === 401 || res.status === 403 || res.status === 422) throw new KaraokeError('ke_login_failed');
    if (!res.ok) throw new KaraokeError('ke_unreachable');
    const cookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).map((c) => c.split(';')[0]).find((c) => c.startsWith('keToken='));
    if (!cookie) throw new KaraokeError('ke_login_failed');
    return { base, cookie };
  }

  async connect() {
    const { base, cookie } = await this.login();
    const wsUrl = `${base.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket&library=0&stars=0`;
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
      this.ws = ws;
      let opened = false;
      ws.onopen = () => { opened = true; };
      ws.onerror = () => { if (!opened) reject(new KaraokeError('ke_unreachable')); };
      ws.onclose = () => {
        this.connected = false;
        if (!opened) return reject(new KaraokeError('ke_unreachable'));
        if (!this.stopped) { this.error = this.error || 'ke_disconnected'; this.schedule(); }
        return resolve();
      };
      ws.onmessage = (ev) => {
        const msg = typeof ev.data === 'string' ? ev.data : '';
        if (msg === '2') { ws.send('3'); return; }
        if (msg.startsWith('0')) { ws.send('40'); return; }
        if (msg.startsWith('40')) { this.connected = true; this.error = ''; this.delay = 3000; return; }
        if (msg.startsWith('42')) {
          let arr;
          try { arr = JSON.parse(msg.slice(2)); } catch { return; }
          if (arr[0] === 'action' && arr[1]) this.onAction(arr[1]);
        }
      };
      // resolve as soon as the first queue arrives; the socket stays open
      this.waiters.push(resolve);
      setTimeout(() => { if (!this.queue) { this.waiters = this.waiters.filter((w) => w !== resolve); reject(new KaraokeError('ke_no_data')); } }, 15000).unref();
    });
  }

  onAction(a) {
    if (a.type === AUTH_ERROR) { this.error = 'ke_login_failed'; this.stop(); return; }
    if (a.type === LIBRARY_PUSH && a.payload) {
      const songs = (a.payload.songs && a.payload.songs.entities) || {};
      const artists = (a.payload.artists && a.payload.artists.entities) || {};
      this.songs = {};
      for (const id of Object.keys(songs)) this.songs[id] = { title: songs[id].title, artistId: songs[id].artistId };
      this.artists = {};
      for (const id of Object.keys(artists)) this.artists[id] = artists[id].name;
    } else if (a.type === QUEUE_PUSH && a.payload) {
      this.queue = a.payload;
      const w = this.waiters; this.waiters = []; w.forEach((f) => f());
    } else if (a.type === PLAYER_STATUS && a.payload) {
      this.player = { queueId: a.payload.queueId, historyJSON: a.payload.historyJSON, isPlaying: !!a.payload.isPlaying };
    } else if (a.type === PLAYER_LEAVE) {
      this.player = null;
    }
  }

  // now = the song being sung, items = the songs still to come, in order
  snapshot(limit = 12) {
    if (!this.configured) return { configured: false };
    const out = { configured: true, connected: this.connected, error: this.connected ? '' : this.error, now: null, items: [], total: 0 };
    if (!this.queue) return out;
    const label = (id) => {
      const e = this.queue.entities[id] || {};
      const song = this.songs[e.songId] || {};
      return { singer: e.userDisplayName || '', title: song.title || '', artist: this.artists[song.artistId] || '' };
    };
    let history = [];
    try { history = JSON.parse((this.player && this.player.historyJSON) || '[]'); } catch { /* no history */ }
    const cur = this.player ? this.player.queueId : -1;
    const ids = (this.queue.result || []).filter((id) => this.queue.entities[id]);
    if (cur > 0 && this.queue.entities[cur]) out.now = { ...label(cur), playing: !!(this.player && this.player.isPlaying) };
    const upcoming = ids.filter((id) => id !== cur && !history.includes(id));
    out.total = upcoming.length;
    out.items = upcoming.slice(0, limit).map(label);
    return out;
  }

  // one-off check for the admin page: sign in, connect and wait for the queue
  static async probe(opts) {
    const c = new KaraokeClient(opts);
    c.stopped = false;
    try {
      await c.connect();
      const snap = c.snapshot(3);
      return { ok: true, queue: snap.total + (snap.now ? 1 : 0), songs: Object.keys(c.songs).length };
    } finally { c.stop(); }
  }
}

module.exports = { KaraokeClient, KaraokeError };
