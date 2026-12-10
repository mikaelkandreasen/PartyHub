'use strict';

(async () => {
  const { t, api, h, errorText } = PH;
  await PH.initI18n();
  const topbar = document.getElementById('topbar');
  const stage = document.getElementById('stage');

  let drinks = [];
  let links = [];
  let cat = '';
  let query = '';
  let portions = 1;
  let current = null;

  // ---- scaling of "5 cl white rum" for batches: the leading number is multiplied, everything else is kept
  const num = (s) => parseFloat(String(s).replace(',', '.'));
  const fmt = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
  function scaleLine(line, k) {
    const m = /^(\d+(?:[.,]\d+)?)(\s+.*)$/.exec(line);
    if (!m || k === 1) return line;
    const total = num(m[1]) * k;
    let out = `${fmt(total)}${m[2]}`;
    if (/^\s+cl\b/i.test(m[2]) && total >= 100) out += ` (${fmt(total / 100)} l)`;
    return out;
  }

  // ---- top bar: logo, quick links (karaoke, photobooth ...), fullscreen, admin
  const fsBtn = h('button', { type: 'button', onclick: () => {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {});
  } }, t('bar.fullscreen'));
  document.addEventListener('fullscreenchange', () => { fsBtn.textContent = document.fullscreenElement ? t('bar.exit_fullscreen') : t('bar.fullscreen'); });
  const linksBox = h('span', { class: 'row', style: 'gap:.5rem' });
  topbar.append(
    h('span', { class: 'brand' }, h('img', { class: 'brandlogo', src: '/brand/SAEM_logo_reverse.svg', alt: 'SAEM' }), h('span', { class: 'product' }, t('app.name'))),
    linksBox, fsBtn,
    h('a', { id: 'adm', class: 'btn', href: '/login?next=/admin&back=/bar' }, t('bar.admin')));

  // ---- recipe dialog
  const dlg = h('dialog', { class: 'recipe' });
  document.body.append(dlg);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  function renderRecipe() {
    const d = current;
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': t('bar.portions') }, h('span', { class: 'lbl' }, t('bar.portions')),
      [1, 2, 4, 8].map((k) => h('button', { type: 'button', 'aria-pressed': String(k === portions), onclick: () => { portions = k; renderRecipe(); } }, `×${k}`)));
    dlg.replaceChildren(...[
      h('div', { class: 'head' }, h('span', { class: 'emoji' }, d.emoji), h('h2', {}, d.name),
        h('button', { type: 'button', class: 'x', 'aria-label': t('common.close'), onclick: () => dlg.close() }, '×')),
      d.glass ? h('p', { class: 'meta' }, h('b', {}, t('bar.glass')), d.glass) : '',
      d.garnish ? h('p', { class: 'meta' }, h('b', {}, t('bar.garnish')), d.garnish) : '',
      seg,
      h('h3', {}, t('bar.ingredients')),
      h('ul', { class: 'ingr' }, d.ingredients.map((l) => h('li', {}, scaleLine(l, portions)))),
      d.steps.length ? [h('h3', {}, t('bar.steps')), h('ol', { class: 'steps' }, d.steps.map((s) => h('li', {}, s)))] : '',
      d.note ? [h('h3', {}, t('bar.note')), h('p', {}, d.note)] : '',
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => dlg.close() }, t('common.close')))].flat());
  }
  function open(d) { current = d; portions = 1; renderRecipe(); dlg.showModal(); }

  // ---- menu
  const title = h('h1', {}, t('bar.title'));
  const search = h('input', { type: 'search', placeholder: t('bar.search'), 'aria-label': t('bar.search'), autocomplete: 'off', oninput: (e) => { query = e.target.value.trim().toLowerCase(); renderTiles(); } });
  const tiles = h('div', { class: 'tiles' });
  const empty = h('p', { class: 'empty', hidden: true }, t('bar.empty'));
  stage.replaceChildren(title, h('div', { class: 'filters', id: 'filters' }), tiles, empty);

  function renderChips() {
    const cats = [...new Set(drinks.map((d) => d.category))];
    const bar = document.getElementById('filters');
    bar.replaceChildren(
      ...[['', t('bar.all')], ...cats.map((c) => [c, c])].map(([val, label]) =>
        h('button', { type: 'button', class: `chip${cat === val ? ' on' : ''}`, onclick: () => { cat = val; renderChips(); renderTiles(); } }, label)),
      search);
  }
  function renderTiles() {
    const list = drinks.filter((d) => (!cat || d.category === cat) && (!query || `${d.name} ${d.ingredients.join(' ')}`.toLowerCase().includes(query)));
    tiles.replaceChildren(...list.map((d) => h('button', { type: 'button', class: 'tile', onclick: () => open(d) },
      h('span', { class: 'emoji' }, d.emoji), h('span', { class: 'name' }, d.name), h('span', { class: 'cat' }, d.category))));
    empty.hidden = list.length > 0;
  }

  try {
    const data = await api('/api/bar');
    drinks = data.drinks;
    links = data.links;
  } catch (ex) { stage.replaceChildren(h('p', { class: 'error' }, errorText(ex))); return; }
  linksBox.replaceChildren(...links.map((l) => h('a', { class: 'btn link', href: l.url, target: '_blank', rel: 'noopener' }, `${l.icon} ${l.label}`)));
  renderChips();
  renderTiles();
})();
