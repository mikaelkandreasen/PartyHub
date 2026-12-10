'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');
const { Sonos, validHost, esc } = require('../src/sonos');

// A pretend Sonos speaker: answers the SOAP calls PartyHub makes and records the ones that change something.
const calls = [];
let fake; let fakePort;
const soap = (inner) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${inner}</s:Body></s:Envelope>`;
function respond(action, body, port) {
  const arg = (n) => (new RegExp(`<${n}>([^<]*)</${n}>`).exec(body) || [])[1];
  switch (action) {
    case 'GetZoneGroupState': {
      const state = `<ZoneGroups><ZoneGroup Coordinator="RINCON_A01" ID="RINCON_A01:1"><ZoneGroupMember UUID="RINCON_A01" Location="http://127.0.0.1:${port}/xml/device_description.xml" ZoneName="Garden" Icon="x"/><ZoneGroupMember UUID="RINCON_B02" Location="http://127.0.0.2:${port}/xml/device_description.xml" ZoneName="Terrace"/></ZoneGroup></ZoneGroups>`;
      return `<u:GetZoneGroupStateResponse><ZoneGroupState>${esc(state)}</ZoneGroupState></u:GetZoneGroupStateResponse>`;
    }
    case 'GetTransportInfo': return '<u:GetTransportInfoResponse><CurrentTransportState>PLAYING</CurrentTransportState></u:GetTransportInfoResponse>';
    case 'GetPositionInfo': {
      const didl = '<DIDL-Lite><item><dc:title>Song &amp; Dance</dc:title><dc:creator>The Band</dc:creator></item></DIDL-Lite>';
      return `<u:GetPositionInfoResponse><TrackMetaData>${esc(didl)}</TrackMetaData></u:GetPositionInfoResponse>`;
    }
    case 'GetGroupVolume': return '<u:GetGroupVolumeResponse><CurrentVolume>25</CurrentVolume></u:GetGroupVolumeResponse>';
    case 'Browse': {
      const md = '<DIDL-Lite><item id="x"><dc:title>Party</dc:title></item></DIDL-Lite>';
      const didl = `<DIDL-Lite><item id="FV:2/1"><dc:title>Radio 24syv</dc:title><res protocolInfo="x">x-sonosapi-stream:s1</res><r:resMD>${esc(md)}</r:resMD></item>`
        + `<item id="FV:2/2"><dc:title>Party mix</dc:title><res protocolInfo="x">x-rincon-cpcontainer:1006206cplaylist%3a123?sid=9</res><r:resMD>${esc(md)}</r:resMD></item></DIDL-Lite>`;
      return `<u:BrowseResponse><Result>${esc(didl)}</Result><NumberReturned>2</NumberReturned></u:BrowseResponse>`;
    }
    default: calls.push({ action, host: undefined, SetVolume: arg('DesiredVolume'), uri: arg('CurrentURI') || arg('EnqueuedURI') }); return `<u:${action}Response/>`;
  }
}

before(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const action = /#(\w+)"/.exec(req.headers.soapaction || '')[1];
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(soap(respond(action, body, fakePort)));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
});
after(() => fake.close());

test('only local network addresses are accepted as speaker host', () => {
  for (const ok of ['192.168.1.50', '10.0.0.7', '172.16.5.5', '127.0.0.1', 'sonos-garden', 'sonos.local']) assert.ok(validHost(ok), ok);
  for (const bad of ['8.8.8.8', 'example.com', 'http://192.168.1.5', '192.168.1.5:1400', '', 'a b', '172.32.0.1', '169.254.169.254']) assert.ok(!validHost(bad), bad);
});

test('talks to a speaker: group, status, favorites', async () => {
  const sonos = new Sonos({ host: '127.0.0.1', port: fakePort });
  const topo = await sonos.topology();
  assert.deepEqual(topo.rooms, ['Garden', 'Terrace']);
  assert.equal(topo.uuid, 'RINCON_A01');
  const st = await sonos.status();
  assert.deepEqual([st.state, st.volume, st.title, st.artist], ['PLAYING', 25, 'Song & Dance', 'The Band']);
  const favs = await sonos.favorites();
  assert.deepEqual(favs.map((f) => [f.title, f.kind]), [['Radio 24syv', 'stream'], ['Party mix', 'container']]);
  assert.ok(favs[1].meta.startsWith('<DIDL-Lite>'));
});

test('an unreachable speaker gives a clear error', async () => {
  await assert.rejects(() => new Sonos({ host: '127.0.0.1', port: 1, timeout: 500 }).status(), /sonos_unreachable/);
});

test('bar API: music status, play a favorite, transport, volume is capped, scenes', async () => {
  calls.length = 0;
  const s = await start({ sonosPort: fakePort });
  try {
    const admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
    assert.equal((await s.call('GET', '/api/music', undefined, admin)).json.configured, false);
    assert.equal((await s.call('POST', '/api/music/play', { id: 'x' }, admin)).json.error, 'sonos_not_configured');
    assert.equal((await s.call('PUT', '/api/settings', { lockMinutes: 5, sonosHost: '8.8.8.8', sonosMaxVolume: 70 }, admin)).json.error, 'invalid_sonos_host');
    assert.equal((await s.call('POST', '/api/music/test', { host: '8.8.8.8' }, admin)).status, 400);
    const test = await s.call('POST', '/api/music/test', { host: '127.0.0.1' }, admin);
    assert.deepEqual(test.json.status.rooms, ['Garden', 'Terrace']);
    await s.call('PUT', '/api/settings', { lockMinutes: 5, sonosHost: '127.0.0.1', sonosMaxVolume: 50 }, admin);
    assert.equal((await s.call('GET', '/api/bar', undefined, admin)).json.musicConfigured, true);

    const m = (await s.call('GET', '/api/music', undefined, admin)).json;
    assert.equal(m.reachable, true);
    assert.equal(m.maxVolume, 50);
    assert.deepEqual(m.favorites.map((f) => f.title), ['Radio 24syv', 'Party mix']);
    assert.ok(!JSON.stringify(m).includes('x-sonosapi'), 'raw sonos addresses are not sent to the browser');

    // a stream is set directly, a playlist goes through the queue
    assert.equal((await s.call('POST', '/api/music/play', { id: m.favorites[0].id }, admin)).status, 200);
    assert.deepEqual(calls.map((c) => c.action), ['SetAVTransportURI', 'Play']);
    calls.length = 0;
    assert.equal((await s.call('POST', '/api/music/play', { id: m.favorites[1].id }, admin)).status, 200);
    assert.deepEqual(calls.map((c) => c.action), ['RemoveAllTracksFromQueue', 'AddURIToQueue', 'SetAVTransportURI', 'Play']);
    assert.equal(calls[2].uri, 'x-rincon-queue:RINCON_A01#0');
    assert.equal((await s.call('POST', '/api/music/play', { id: 'unknown' }, admin)).json.error, 'favorite_not_found');

    calls.length = 0;
    assert.equal((await s.call('POST', '/api/music/control', { action: 'pause' }, admin)).status, 200);
    assert.equal((await s.call('POST', '/api/music/control', { action: 'explode' }, admin)).status, 400);
    assert.equal(calls[0].action, 'Pause');
    calls.length = 0;
    assert.equal((await s.call('POST', '/api/music/volume', { volume: 90 }, admin)).json.volume, 50, 'capped at the highest allowed volume');
    assert.equal(calls[0].SetVolume, '50');

    // scenes: favorite by name + volume
    await s.call('PUT', '/api/scenes', { scenes: [{ name: 'Fest', emoji: '🎉', favorite: 'party MIX', volume: 80 }, { name: 'Weg', favorite: 'findes ikke', volume: 10 }] }, admin);
    const scenes = (await s.call('GET', '/api/scenes', undefined, admin)).json.scenes;
    calls.length = 0;
    assert.equal((await s.call('POST', `/api/scenes/${scenes[0].id}/activate`, {}, admin)).status, 200);
    assert.equal(calls.at(-1).action, 'SetGroupVolume');
    assert.equal(calls.at(-1).SetVolume, '50', 'a scene cannot exceed the cap either');
    assert.equal((await s.call('POST', `/api/scenes/${scenes[1].id}/activate`, {}, admin)).json.error, 'favorite_not_found');
  } finally { await s.stop(); }
});

test('a dead speaker is reported, not crashed on', async () => {
  const s = await start({ sonosPort: 1 });
  try {
    const admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
    await s.call('PUT', '/api/settings', { lockMinutes: 5, sonosHost: '127.0.0.1', sonosMaxVolume: 70 }, admin);
    assert.equal((await s.call('GET', '/api/music', undefined, admin)).json.reachable, false);
    const r = await s.call('POST', '/api/music/control', { action: 'play' }, admin);
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'sonos_unreachable');
  } finally { await s.stop(); }
});
