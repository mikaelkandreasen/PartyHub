'use strict';

// Stock tab: how much of each ingredient is left (in cl). Drinks made from the bar page or through orders take their
// ingredients from it; at 0 the ingredient is marked out and the drinks that need it disappear from the menu.
ADMIN.register('stock', 'tab.stock', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const list = h('div', { style: 'overflow-x:auto' });
  const filter = h('input', { type: 'search', placeholder: t('stock.filter'), 'aria-label': t('stock.filter'), oninput: () => draw() });
  let items = [];
  const cl = (ml) => (ml === null ? '' : String(Math.round(ml / 10 * 10) / 10));
  const put = async (body) => { try { items = (await api('/api/inventory', { method: 'PUT', body })).items; msg.className = 'msg'; msg.textContent = ''; draw(); } catch (ex) { msg.className = 'msg error'; msg.textContent = errorText(ex); } };
  const clInput = (value, label, onset) => h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', value, 'aria-label': label, style: 'width:6rem', onchange: (e) => { const v = e.target.value; if (v !== '') onset(Math.round(Number(v) * 10)); } });
  function draw() {
    const q = filter.value.trim().toLowerCase();
    const rows = items.filter((i) => !q || i.key.includes(q));
    list.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, ['stock.col_item', 'stock.col_left', 'stock.col_low', 'stock.col_add', 'stock.col_use'].map((k) => h('th', {}, t(k))), h('th', {}, ''))),
      h('tbody', {}, rows.map((i) => h('tr', { class: i.out ? 'outrow' : '' },
        h('td', {}, i.key, i.out ? h('span', { class: 'badge' }, ` ${t('stock.out')}`) : ''),
        h('td', {}, clInput(cl(i.ml), `${i.key} – ${t('stock.col_left')}`, (ml) => put({ key: i.key, ml }))),
        h('td', {}, i.tracked ? clInput(cl(i.lowMl), `${i.key} – ${t('stock.col_low')}`, (lowMl) => put({ key: i.key, lowMl })) : ''),
        h('td', {}, i.tracked ? [70, 100].map((n) => h('button', { type: 'button', onclick: () => put({ key: i.key, add: n * 10 }) }, `+${n}`)) : ''),
        h('td', { class: 'muted' }, t('stock.use', { n: i.drinks, cl: i.avgMl ? Math.round(i.avgMl / 10 * 10) / 10 : 0 })),
        h('td', {}, i.tracked ? h('button', { type: 'button', onclick: () => put({ key: i.key, track: false }) }, t('stock.stop')) : ''))))));
  }
  // shopping list: what is out or low, and what the chosen event used
  const shop = h('div', {});
  const evSel = h('select', { 'aria-label': t('stock.shop_for'), onchange: () => loadShop() });
  const fmt = (ml) => `${Math.round(ml / 10 * 10) / 10} cl`;
  async function loadShop() {
    const d = await api(`/api/shopping?event=${encodeURIComponent(evSel.value)}`);
    const kegText = d.kegs.map((k) => `${k.name}: ${k.glassesLeft ? t('stock.kegs_left', { n: k.glassesLeft }) : t('stock.out')}`);
    const text = [...kegText, ...d.low.map((l) => `${l.key}: ${l.ml <= 0 ? t('stock.out') : fmt(l.ml)}${l.usedMl ? ` (${t('stock.used')} ${fmt(l.usedMl)})` : ''}`)].join('\n');
    shop.replaceChildren(
      d.low.length || d.kegs.length ? [h('ul', {}, d.kegs.map((k) => h('li', {}, `🍺 `, h('strong', {}, k.name), ` – ${k.glassesLeft ? t('stock.kegs_left', { n: k.glassesLeft }) : t('stock.out')}`)), d.low.map((l) => h('li', {}, h('strong', {}, l.key), ` – ${l.ml <= 0 ? t('stock.out') : t('stock.left_cl', { cl: fmt(l.ml) })}`, l.usedMl ? ` · ${t('stock.used')} ${fmt(l.usedMl)}` : ''))),
        h('button', { type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(text); msg.className = 'msg ok'; msg.textContent = t('stock.copied'); } catch { msg.className = 'msg error'; msg.textContent = text; } } }, t('stock.copy'))] : h('p', { class: 'muted' }, t('stock.shop_none')),
      d.usage.length ? [h('h4', {}, t('stock.usage')), h('table', {}, h('tbody', {}, d.usage.map((u) => h('tr', {}, h('td', {}, u.key), h('td', {}, fmt(u.usedMl)), h('td', { class: 'muted' }, u.leftMl === null ? '' : t('stock.left_cl', { cl: fmt(u.leftMl) }))))))] : '');
  }
  box.replaceChildren(h('h2', {}, t('stock.title')), h('p', { class: 'muted' }, t('stock.intro')), msg, h('div', { class: 'row' }, filter), h('div', { class: 'card' }, list),
    h('div', { class: 'card' }, h('h3', {}, t('stock.shop')), h('p', { class: 'muted' }, t('stock.shop_hint')), evSel, shop));
  try { const evs = (await api('/api/events')).events || []; evSel.replaceChildren(h('option', { value: 'all' }, t('stock.all_events')), ...evs.map((e) => h('option', { value: e.id }, e.name))); await loadShop(); } catch { /* shown empty */ }
  items = (await api('/api/inventory')).items;
  draw();
});
