'use strict';

// Guest menu: opened from the QR code on a phone. Read-only, no sign-in.
(async () => {
  const { t, h } = PH;
  await PH.initI18n();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const main = document.getElementById('main');
  let data;
  try {
    const res = await fetch('/api/menu');
    if (!res.ok) throw new Error('menu');
    data = await res.json();
  } catch { main.replaceChildren(h('p', { class: 'error' }, t('common.error'))); return; }

  document.getElementById('h1').textContent = data.event ? data.event.name : t('menu.title');
  document.getElementById('sub').textContent = [data.event && data.event.date, data.event && data.event.note].filter(Boolean).join(' · ');
  const cats = [...new Set(data.drinks.map((d) => d.category))];
  main.replaceChildren(
    h('div', { class: 'toolbar' }, h('button', { type: 'button', onclick: () => window.print() }, t('menu.print'))),
    ...cats.map((c) => [h('h2', {}, c), data.drinks.filter((d) => d.category === c).map((d) => h('div', { class: 'item' },
      d.image ? h('img', { src: d.image, alt: '', loading: 'lazy' }) : h('div', { class: 'em' }, d.emoji),
      h('div', {}, h('h3', {}, d.name), h('p', {}, d.ingredients.join(' · ')),
        d.alcohol ? h('p', { class: 'u' }, t(d.alcohol.abv === null ? 'bar.units_only_short' : 'bar.units_menu', { units: PH.fmtNum(d.alcohol.units), abv: d.alcohol.abv === null ? '' : PH.fmtNum(d.alcohol.abv) })) : h('p', { class: 'u' }, t('bar.no_alcohol')))))]).flat(2),
    data.drinks.length ? '' : h('p', {}, t('menu.empty')),
    h('p', { class: 'foot' }, t('menu.foot')));
})();
