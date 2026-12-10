'use strict';

// Printable recipe book: every active drink with ingredients and method, grouped by category.
(async () => {
  const { t, api, h } = PH;
  await PH.initI18n();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const main = document.getElementById('main');
  let data;
  try { data = await api('/api/bar'); } catch { main.replaceChildren(h('p', { class: 'error' }, t('menu.offline'))); return; }
  const cats = [...new Set(data.drinks.map((d) => d.category))];
  main.replaceChildren(
    h('div', { class: 'toolbar' }, h('button', { type: 'button', class: 'primary', onclick: () => window.print() }, t('recipes.print')), h('a', { class: 'btn', href: '/bar' }, t('recipes.back'))),
    ...cats.map((c) => [h('h2', {}, c), data.drinks.filter((d) => d.category === c).map((d) => h('article', { class: 'rcp' },
      h('h3', {}, `${d.emoji} ${d.name}`),
      h('p', { class: 'meta' }, [d.glass ? `${t('recipes.glass')}: ${d.glass}` : '', d.garnish ? `${t('recipes.garnish')}: ${d.garnish}` : ''].filter(Boolean).join(' · ')),
      h('div', { class: 'cols' },
        h('div', {}, h('h4', {}, t('recipes.ingredients')), h('ul', {}, d.ingredients.map((i) => h('li', {}, i)))),
        h('div', {}, h('h4', {}, t('recipes.method')), h('ol', {}, d.steps.map((s) => h('li', {}, s))))),
      d.note ? h('p', { class: 'muted' }, d.note) : ''))]).flat(2));
})();
