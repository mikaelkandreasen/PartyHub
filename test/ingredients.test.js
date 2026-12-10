'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseIngredient, alcoholStats, stockKeys } = require('../src/ingredients');

test('ingredient lines: amount, unit, name and stock key', () => {
  const p = parseIngredient('5 cl hvid rom');
  assert.deepEqual([p.amount, p.unit, p.key, p.ml, p.abv], [5, 'cl', 'hvid rom', 50, 40]);
  assert.equal(parseIngredient('4,5 cl vodka').ml, 45);
  assert.equal(parseIngredient('2 dashes Angostura bitter').key, 'angostura bitter');
  assert.equal(parseIngredient('3 cl friskbrygget espresso').key, 'espresso');
  assert.equal(parseIngredient('2 cl frisk limesaft').key, 'limesaft');
  assert.equal(parseIngredient('Danskvand til top').key, 'danskvand');
  assert.equal(parseIngredient('4 cl likør (20%)').abv, 20, 'a percentage in brackets overrides the table');
});

test('ice never counts as missing', () => {
  assert.ok(parseIngredient('Masser af is').basic);
  assert.ok(parseIngredient('1 skefuld knust is').basic);
  assert.deepEqual(stockKeys(['5 cl gin', '15 cl tonic', 'Masser af is']), ['gin', 'tonic']);
});

test('Danish letters work in the spirit table (word boundaries)', () => {
  assert.equal(parseIngredient('25 cl fadøl').abv, 4.6);
  assert.equal(parseIngredient('4 cl rødvin').abv, 12);
  assert.equal(parseIngredient('12 cl ginger beer').abv, 0, 'ginger beer is not beer');
});

test('alcohol: units and strength, strength left out with an unmeasured top-up', () => {
  const gt = alcoholStats(['5 cl gin', '15 cl tonic']);
  assert.equal(gt.units, 1.3);
  assert.equal(gt.abv, 10);
  assert.equal(alcoholStats(['5 cl hvid rom', '2 cl frisk limesaft', 'Danskvand til top']).abv, null);
  assert.equal(alcoholStats(['2 cl limesaft', '15 cl danskvand']), null);
  assert.equal(alcoholStats(['3 cl gin', '3 cl Campari', '3 cl rød vermouth']).units, 1.6);
});
