'use strict';

// Ingredient lines are free text ("5 cl hvid rom"). This module reads them just well enough to
//  - make a stock key per ingredient ("hvid rom"), so the bar can show what is missing,
//  - estimate alcohol strength and Danish units ("genstande", 12 g pure alcohol) for a drink.
// The numbers are indicative: ice melt-water and unmeasured top-ups are not counted.

const UNIT_ML = { cl: 10, ml: 1, dl: 100, l: 1000, dash: 0.9, dashes: 0.9 };
const LINE = /^\s*(\d+(?:[.,]\d+)?)(?:\s*(cl|ml|dl|l|tsk|spsk|dashes|dash|stk)(?=\s|$))?\s*(.*)$/i;

// first match wins; ABV in % by volume. \b does not work with æ/ø/å, so words are delimited with Unicode letters.
const word = (alt) => new RegExp(`(?<![\\p{L}])(?:${alt})(?![\\p{L}])`, 'u');
const ABV_TABLE = [
  [word('rom|rum'), 40], [word('gin'), 40], [word('vodka'), 40], [word('tequila'), 40],
  [word('whiskey|whisky|bourbon|rye|scotch'), 40], [word('cognac|brandy|calvados'), 40],
  [word('triple sec|cointreau|curaçao|curacao'), 30], [word('campari'), 25], [word('aperol'), 11],
  [word('vermouth'), 15], [word('prosecco|champagne|cava|cremant'), 11], [word('rødvin|hvidvin|vin'), 12],
  [word('kaffelikør|kahlua|kahlúa'), 20], [word('amaretto'), 24], [word('baileys|irish cream'), 17],
  [word('fadøl|øl|pilsner'), 4.6], [word('sherry'), 18], [word('porto'), 20], [word('angostura|bitter'), 44],
];

const num = (s) => parseFloat(String(s).replace(',', '.'));

function stockKey(name) {
  return String(name)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\btil top\b/g, ' ')
    .replace(/^\s*(masser af|lidt|en skefuld|skefuld)\s+/, '')
    .replace(/^\s*(frisk|friskpresset|friskbrygget|friske|afkølet)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Ice is always available, so it never counts as missing.
const isBasic = (key) => key === '' || /(^|\s)is$/.test(key) || /isterning/.test(key);

function parseIngredient(line) {
  const raw = String(line);
  const m = LINE.exec(raw);
  const amount = m ? num(m[1]) : null;
  const unit = m && m[2] ? m[2].toLowerCase() : null;
  const name = (m ? m[3] : raw).trim();
  const key = stockKey(name);
  const override = /\((\d+(?:[.,]\d+)?)\s*%\)/.exec(raw);
  let abv = 0;
  if (override) abv = num(override[1]);
  else for (const [re, v] of ABV_TABLE) if (re.test(key)) { abv = v; break; }
  const ml = amount !== null && unit && UNIT_ML[unit] ? amount * UNIT_ML[unit] : null;
  return { raw, amount, unit, name, key, ml, abv, basic: isBasic(key) };
}

// { abv: % (rounded to .5) or null, units: Danish genstande (1 decimal) } or null when there is no alcohol.
// The strength is left out when the recipe has an unmeasured top-up ("Danskvand til top"), because it cannot be known.
function alcoholStats(lines) {
  let alcoholMl = 0;
  let totalMl = 0;
  let topUp = false;
  for (const p of lines.map(parseIngredient)) {
    if (p.amount === null && /til top\b/i.test(p.raw)) topUp = true;
    if (p.ml === null) continue;
    totalMl += p.ml;
    alcoholMl += p.ml * (p.abv / 100);
  }
  if (alcoholMl <= 0 || totalMl <= 0) return null;
  const grams = alcoholMl * 0.789;
  return { abv: topUp ? null : Math.round((alcoholMl / totalMl) * 200) / 2, units: Math.round((grams / 12) * 10) / 10 };
}

// the distinct, non-ice stock keys of a drink
const stockKeys = (lines) => [...new Set(lines.map(parseIngredient).filter((p) => !p.basic).map((p) => p.key))];

module.exports = { parseIngredient, alcoholStats, stockKeys, stockKey, isBasic };
