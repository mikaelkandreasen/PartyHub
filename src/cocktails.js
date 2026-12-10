'use strict';

// Online cocktail search for the bar page: when the own drink list has no match, the bartender can look the name up in
// TheCocktailDB (free, English, measures in oz/cl as written there). The server does the lookup, so guests' and
// bartenders' browsers never contact another site and the content security policy stays closed. Results are cached for
// a day and only the fields the bar needs are passed on; nothing is stored in PartyHub.

const CACHE_MS = 24 * 3600e3;
const MAX_RESULTS = 8;

function clean(s, n) { return String(s || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n); }

function normalize(d) {
  const ingredients = [];
  for (let i = 1; i <= 15; i++) {
    const name = clean(d[`strIngredient${i}`], 60);
    if (name) ingredients.push({ name, measure: clean(d[`strMeasure${i}`], 40) });
  }
  return {
    id: clean(d.idDrink, 20), name: clean(d.strDrink, 80), category: clean(d.strCategory, 40), alcoholic: clean(d.strAlcoholic, 30),
    glass: clean(d.strGlass, 40), ingredients, instructions: clean(d.strInstructions, 1500),
  };
}

function registerCocktails(ctx) {
  const { route, BAR, U, cfg } = ctx;
  const limiter = U.limiter(30, 60 * 1000);
  const cache = new Map();

  route('GET', '/api/cocktails/search', BAR, async ({ res, query, ip }) => {
    if (!cfg.cocktailApi) throw U.httpError(404, 'search_off');
    const q = clean(query.get('q'), 40).toLowerCase();
    if (q.length < 2) throw U.httpError(400, 'invalid_query');
    if (limiter.blocked(ip)) throw U.httpError(429, 'too_many_attempts');
    limiter.record(ip);
    const hit = cache.get(q);
    if (hit && Date.now() - hit.at < CACHE_MS) return U.sendJson(res, 200, { results: hit.results, cached: true });
    let body;
    try {
      const r = await fetch(`${cfg.cocktailApi}/search.php?s=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error(`status ${r.status}`);
      body = JSON.parse((await r.text()).slice(0, 500000));
    } catch { throw U.httpError(502, 'search_unreachable'); }
    const results = (Array.isArray(body && body.drinks) ? body.drinks : []).slice(0, MAX_RESULTS).map(normalize).filter((d) => d.name);
    if (cache.size > 200) cache.clear();
    cache.set(q, { at: Date.now(), results });
    U.sendJson(res, 200, { results, cached: false });
  });

  return { stop() { cache.clear(); } };
}

module.exports = { registerCocktails, normalize };
