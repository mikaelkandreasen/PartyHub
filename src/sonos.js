'use strict';

// Minimal local control of Sonos (also the old S1 system) over UPnP/SOAP on port 1400. No dependencies, no cloud.
// The Sonos cloud API is S2-only and Spotify's Web API cannot control Sonos, so this talks to the speakers directly.
// Spotify content is played through Sonos favorites (the Spotify account must be linked in the Sonos app).

const http = require('node:http');

const SERVICES = {
  AVTransport: { path: '/MediaRenderer/AVTransport/Control', urn: 'urn:schemas-upnp-org:service:AVTransport:1' },
  RenderingControl: { path: '/MediaRenderer/RenderingControl/Control', urn: 'urn:schemas-upnp-org:service:RenderingControl:1' },
  GroupRenderingControl: { path: '/MediaRenderer/GroupRenderingControl/Control', urn: 'urn:schemas-upnp-org:service:GroupRenderingControl:1' },
  ZoneGroupTopology: { path: '/ZoneGroupTopology/Control', urn: 'urn:schemas-upnp-org:service:ZoneGroupTopology:1' },
  ContentDirectory: { path: '/MediaServer/ContentDirectory/Control', urn: 'urn:schemas-upnp-org:service:ContentDirectory:1' },
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml); return m ? m[1] : ''; };

// Only addresses on the local network may be used, so an admin typo or a hostile value cannot point the server elsewhere.
function validHost(host) {
  const h = String(host || '').trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }
  return /^[a-z0-9][a-z0-9-]{0,40}(\.local)?$/i.test(h);
}

class SonosError extends Error {}

class Sonos {
  constructor({ host, port = 1400, timeout = 3000 }) {
    if (!validHost(host)) throw new SonosError('invalid_sonos_host');
    this.host = host; this.port = port; this.timeout = timeout;
  }

  // one SOAP call; args is an ordered list of [name, value] (the speakers are picky about order)
  call(host, service, action, args = []) {
    const s = SERVICES[service];
    const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${s.urn}">${args.map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
    return new Promise((resolve, reject) => {
      const req = http.request({
        host, port: this.port, path: s.path, method: 'POST', timeout: this.timeout,
        headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${s.urn}#${action}"`, 'Content-Length': Buffer.byteLength(body) },
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { data += c; if (data.length > 2e6) req.destroy(new SonosError('too_large')); });
        res.on('end', () => (res.statusCode === 200 ? resolve(data) : reject(new SonosError(`sonos_http_${res.statusCode}`))));
      });
      req.on('timeout', () => req.destroy(new SonosError('sonos_timeout')));
      req.on('error', (e) => reject(e instanceof SonosError ? e : new SonosError('sonos_unreachable')));
      req.end(body);
    });
  }

  // the group this speaker belongs to: its coordinator (which takes the transport commands) and the member rooms
  async topology() {
    const xml = await this.call(this.host, 'ZoneGroupTopology', 'GetZoneGroupState');
    const state = unesc(tag(xml, 'ZoneGroupState'));
    const groups = [...state.matchAll(/<ZoneGroup Coordinator="([^"]+)"[^>]*>([\s\S]*?)<\/ZoneGroup>/g)].map((g) => ({
      coordinator: g[1],
      members: [...g[2].matchAll(/<ZoneGroupMember UUID="([^"]+)"[^>]*?Location="http:\/\/([^:/"]+)[^"]*"[^>]*?ZoneName="([^"]*)"/g)]
        .map((m) => ({ uuid: m[1], host: m[2], name: unesc(m[3]) })),
    }));
    const group = groups.find((g) => g.members.some((m) => m.host === this.host)) || groups[0];
    if (!group) throw new SonosError('no_group');
    const coord = group.members.find((m) => m.uuid === group.coordinator) || group.members[0];
    return { uuid: coord.uuid, host: coord.host, rooms: group.members.map((m) => m.name) };
  }

  async status() {
    const t = await this.topology();
    const [info, pos, vol] = await Promise.all([
      this.call(t.host, 'AVTransport', 'GetTransportInfo', [['InstanceID', 0]]),
      this.call(t.host, 'AVTransport', 'GetPositionInfo', [['InstanceID', 0]]).catch(() => ''),
      this.call(t.host, 'GroupRenderingControl', 'GetGroupVolume', [['InstanceID', 0]]).catch(() => ''),
    ]);
    const meta = unesc(tag(pos, 'TrackMetaData'));
    return {
      rooms: t.rooms,
      state: tag(info, 'CurrentTransportState') || 'UNKNOWN',
      volume: vol ? Number(tag(vol, 'CurrentVolume')) : null,
      title: unesc(tag(meta, 'dc:title')),
      artist: unesc(tag(meta, 'dc:creator')),
    };
  }

  // what is lined up in the Sonos queue, and which track is playing now (1-based, 0 = unknown)
  async queue(limit = 20) {
    const t = await this.topology();
    const [xml, pos] = await Promise.all([
      this.call(t.host, 'ContentDirectory', 'Browse', [
        ['ObjectID', 'Q:0'], ['BrowseFlag', 'BrowseDirectChildren'], ['Filter', 'dc:title,dc:creator'],
        ['StartingIndex', 0], ['RequestedCount', 100], ['SortCriteria', '']]),
      this.call(t.host, 'AVTransport', 'GetPositionInfo', [['InstanceID', 0]]).catch(() => ''),
    ]);
    const didl = unesc(tag(xml, 'Result'));
    const items = [...didl.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)].map((m) => ({ title: unesc(tag(m[1], 'dc:title')), artist: unesc(tag(m[1], 'dc:creator')) })).filter((i) => i.title);
    const current = Number(tag(pos, 'Track')) || 0;
    return { current, total: items.length, items: items.slice(Math.max(0, current - 1), Math.max(0, current - 1) + limit) };
  }

  async transport(action) {
    const map = { play: ['Play', [['InstanceID', 0], ['Speed', 1]]], pause: ['Pause', [['InstanceID', 0]]], next: ['Next', [['InstanceID', 0]]], previous: ['Previous', [['InstanceID', 0]]] };
    if (!map[action]) throw new SonosError('invalid_action');
    const t = await this.topology();
    await this.call(t.host, 'AVTransport', map[action][0], map[action][1]);
  }

  async setVolume(volume) {
    const v = Math.max(0, Math.min(100, Math.round(Number(volume))));
    if (!Number.isFinite(v)) throw new SonosError('invalid_volume');
    const t = await this.topology();
    await this.call(t.host, 'GroupRenderingControl', 'SetGroupVolume', [['InstanceID', 0], ['DesiredVolume', v]]);
    return v;
  }

  // the Sonos favorites (playlists, radio ...) in the order of the Sonos app
  async favorites() {
    const xml = await this.call(this.host, 'ContentDirectory', 'Browse', [
      ['ObjectID', 'FV:2'], ['BrowseFlag', 'BrowseDirectChildren'], ['Filter', 'dc:title,res,dc:creator,upnp:albumArtURI'],
      ['StartingIndex', 0], ['RequestedCount', 100], ['SortCriteria', ''],
    ]);
    const didl = unesc(tag(xml, 'Result'));
    return [...didl.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)].map((m) => {
      const body = m[1];
      const uri = unesc(tag(body, 'res'));
      return {
        title: unesc(tag(body, 'dc:title')),
        uri,
        meta: unesc(tag(body, 'r:resMD')),
        kind: /^(x-sonosapi-stream|x-sonosapi-radio|x-rincon-mp3radio|aac):/.test(uri) ? 'stream' : 'container',
      };
    }).filter((f) => f.title && f.uri);
  }

  // Streams are set directly; playlists and albums go through the queue (the way the Sonos app does it).
  async playFavorite(fav) {
    const t = await this.topology();
    if (fav.kind === 'stream') {
      await this.call(t.host, 'AVTransport', 'SetAVTransportURI', [['InstanceID', 0], ['CurrentURI', fav.uri], ['CurrentURIMetaData', fav.meta]]);
    } else {
      await this.call(t.host, 'AVTransport', 'RemoveAllTracksFromQueue', [['InstanceID', 0]]);
      await this.call(t.host, 'AVTransport', 'AddURIToQueue', [
        ['InstanceID', 0], ['EnqueuedURI', fav.uri], ['EnqueuedURIMetaData', fav.meta], ['DesiredFirstTrackNumberEnqueued', 0], ['EnqueueAsNext', 1],
      ]);
      await this.call(t.host, 'AVTransport', 'SetAVTransportURI', [['InstanceID', 0], ['CurrentURI', `x-rincon-queue:${t.uuid}#0`], ['CurrentURIMetaData', '']]);
    }
    await this.call(t.host, 'AVTransport', 'Play', [['InstanceID', 0], ['Speed', 1]]);
  }
}

module.exports = { Sonos, SonosError, validHost, esc, unesc };
