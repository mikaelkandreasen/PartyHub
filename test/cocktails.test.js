'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('./helpers');

let s; let admin; let fake; let hits = 0; let mode = 'ok';
before(async () => {
  fake = http.createServer((req, res) => {
    hits += 1;
    if (mode === 'down') { res.writeHead(500); return res.end('x'); }
    const q = new URL(req.url, 'http://x').searchParams.get('s');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (q === 'brazilian') return res.end(JSON.stringify({ drinks: [{ idDrink: '1', strDrink: 'Brazilian Coffee', strCategory: 'Coffee / Tea', strAlcoholic: 'Alcoholic', strGlass: 'Mug', strInstructions: 'Stir.\u0007 Serve.', strIngredient1: 'Cachaca', strMeasure1: '2 oz ', strIngredient2: 'Coffee', strMeasure2: null, strIngredient3: '', strMeasure3: '1' }] }));
    res.end(JSON.stringify({ drinks: null }));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  s = await start({ cocktailApi: `http://127.0.0.1:${fake.address().port}` });
  admin = (await s.call('POST', '/api/login', { password: 'pw' })).cookies.find((c) => c.startsWith('ph_admin='));
});
after(async () => { await s.stop(); fake.close(); });

test('online search: bar/admin only, validated, cleaned, cached; nothing found is an empty list', async () => {
  assert.equal((await s.call('GET', '/api/cocktails/search?q=brazilian')).status, 401);
  assert.equal((await s.call('GET', '/api/cocktails/search?q=a', undefined, admin)).json.error, 'invalid_query');
  const r = await s.call('GET', '/api/cocktails/search?q=Brazilian', undefined, admin);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results[0].ingredients, [{ name: 'Cachaca', measure: '2 oz' }, { name: 'Coffee', measure: '' }], 'empty ingredient dropped, null measure ok');
  assert.equal(r.json.results[0].instructions, 'Stir. Serve.'.replace('. ', '. '), 'control characters removed');
  const before = hits;
  assert.equal((await s.call('GET', '/api/cocktails/search?q=brazilian', undefined, admin)).json.cached, true);
  assert.equal(hits, before, 'second search served from the cache');
  assert.deepEqual((await s.call('GET', '/api/cocktails/search?q=nonexistentdrink', undefined, admin)).json.results, []);
  assert.equal((await s.call('GET', '/api/bar', undefined, admin)).json.onlineSearch, true);
});

test('database down: a clear error, not a crash', async () => {
  mode = 'down';
  const r = await s.call('GET', '/api/cocktails/search?q=mojitoxyz', undefined, admin);
  assert.equal(r.status, 502);
  assert.equal(r.json.error, 'search_unreachable');
  mode = 'ok';
});
