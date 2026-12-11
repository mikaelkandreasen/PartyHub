'use strict';

// Guest menu: opened from the QR code on a phone, no sign-in. Read-only, or with ordering when the admin has turned it on:
// the guest picks drinks, types a name (and a table when required) and follows the order until it is ready.
(async () => {
  const { t, api, h } = PH;
  await PH.initI18n();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const main = document.getElementById('main');
  const mem = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
  };
  let data;
  const cart = new Map();

  async function loadMenu() {
    const res = await fetch('/api/menu');
    if (!res.ok) throw new Error('menu');
    data = await res.json();
  }
  try { await loadMenu(); } catch { main.replaceChildren(h('p', { class: 'error' }, t('menu.offline'))); return; }

  document.getElementById('h1').textContent = data.event ? data.event.name : t('menu.title');
  document.getElementById('sub').textContent = [data.event && data.event.date, data.event && data.event.note].filter(Boolean).join(' · ');

  // ---------------------------------------------------------------- ordering
  const ordering = data.ordering && data.ordering.enabled;
  const statusBox = h('div', { class: 'orderstatus', hidden: true, 'aria-live': 'polite' });
  const cartCount = () => [...cart.values()].reduce((a, b) => a + b, 0);
  const cartBtn = h('button', { type: 'button', class: 'primary', onclick: () => openCheckout() });
  const cartBar = h('div', { class: 'cartbar', hidden: true }, h('span', { class: 'n' }), cartBtn);
  function updateCart() {
    const n = cartCount();
    cartBar.hidden = n === 0;
    cartBar.querySelector('.n').textContent = t('menu.cart', { n });
    cartBtn.textContent = t('menu.order_button');
  }
  function stepper(d) {
    const q = h('output', {}, '0');
    const set = (n) => { n = Math.max(0, Math.min(5, n)); if (n) cart.set(d.id, n); else cart.delete(d.id); q.textContent = String(n); updateCart(); };
    return h('div', { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': t('menu.less', { name: d.name }), onclick: () => set((cart.get(d.id) || 0) - 1) }, '−'), q,
      h('button', { type: 'button', 'aria-label': t('menu.more', { name: d.name }), onclick: () => set((cart.get(d.id) || 0) + 1) }, '+'));
  }

  const checkout = h('dialog', { class: 'tool guest' });
  document.body.append(checkout);
  function openCheckout() {
    const name = h('input', { maxlength: 30, autocomplete: 'given-name', value: mem.get('ph_guest_name') || '', 'aria-label': t('menu.your_name'), placeholder: t('menu.your_name') });
    const note = h('input', { maxlength: 100, 'aria-label': t('menu.note'), placeholder: t('menu.note') });
    const table = data.ordering.requireTable ? h('select', { 'aria-label': t('menu.table') },
      h('option', { value: '' }, t('menu.pick_table')), data.ordering.tables.map((x) => h('option', { value: x }, x))) : null;
    table && mem.get('ph_guest_table') && data.ordering.tables.includes(mem.get('ph_guest_table')) && (table.value = mem.get('ph_guest_table'));
    const err = h('p', { class: 'error', role: 'alert' });
    const send = h('button', { type: 'submit', class: 'primary' }, t('menu.send'));
    const lines = [...cart].map(([id, q]) => h('li', {}, `${q}× ${data.drinks.find((d) => d.id === id).name}`));
    checkout.replaceChildren(h('form', { method: 'dialog', onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!name.value.trim()) { err.textContent = t('menu.need_name'); name.focus(); return; }
      if (table && !table.value) { err.textContent = t('menu.need_table'); table.focus(); return; }
      send.disabled = true;
      try {
        const r = await api('/api/orders', { method: 'POST', body: { name: name.value, table: table ? table.value : '', note: note.value, items: [...cart].map(([id, qty]) => ({ id, qty })) }, redirectOn401: false });
        mem.set('ph_guest_name', name.value.trim()); table && mem.set('ph_guest_table', table.value);
        mem.set('ph_order', r.token);
        cart.clear(); document.querySelectorAll('.stepper output').forEach((o) => { o.textContent = '0'; }); updateCart();
        checkout.close();
        track(true);
      } catch (ex) {
        err.textContent = ({ drink_unavailable: t('menu.unavailable_now'), too_many_attempts: t('menu.slow_down'), orders_off: t('menu.orders_off'), invalid_order: t('menu.order_changed') })[ex.code] || t('menu.send_failed');
        send.disabled = false;
        if (ex.code === 'drink_unavailable' || ex.code === 'invalid_order') loadMenu().catch(() => {});
      }
    } },
      h('h2', {}, t('menu.checkout')), h('ul', { class: 'sum' }, lines),
      h('label', {}, t('menu.your_name')), name, table ? [h('label', {}, t('menu.table')), table] : '', h('label', {}, t('menu.note')), note, err,
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => checkout.close() }, t('common.cancel')), send)));
    checkout.showModal();
    (name.value ? (table || send) : name).focus();
  }

  // ---- follow the order
  let timer = null;
  const label = { new: 'menu.st_new', preparing: 'menu.st_preparing', ready: 'menu.st_ready', done: 'menu.st_done', cancelled: 'menu.st_cancelled' };
  async function track(first) {
    clearInterval(timer);
    const token = mem.get('ph_order');
    if (!token) { statusBox.hidden = true; return; }
    let o;
    try { o = await api(`/api/orders/${token}`, { redirectOn401: false }); } catch (ex) {
      if (ex.status === 404) { mem.del('ph_order'); statusBox.hidden = true; }
      else if (first) { statusBox.hidden = false; statusBox.replaceChildren(h('p', {}, t('menu.status_offline'))); timer = setInterval(() => track(false), 8000); }
      else timer = setInterval(() => track(false), 8000);
      return;
    }
    const open = ['new', 'preparing', 'ready'].includes(o.status);
    statusBox.hidden = false;
    statusBox.className = `orderstatus st-${o.status}`;
    statusBox.replaceChildren(
      h('div', { class: 'lbl' }, t('menu.your_order', { n: o.id })),
      h('div', { class: 'big' }, t(label[o.status])),
      h('div', {}, o.items.map((i) => `${i.qty}× ${i.name}`).join(', ')),
      o.status === 'cancelled' && o.rejectReason ? h('div', { class: 'muted2' }, o.rejectReason) : '',
      o.status === 'new' || o.status === 'preparing' ? h('div', { class: 'muted2' }, o.ahead ? t('menu.ahead', { n: o.ahead }) : t('menu.next_up')) : '',
      h('div', { class: 'row2' },
        o.status === 'new' ? h('button', { type: 'button', onclick: async () => { try { await api(`/api/orders/${token}/cancel`, { method: 'POST', body: {}, redirectOn401: false }); } catch { /* shown on next refresh */ } track(false); } }, t('menu.cancel_order')) : '',
        !open ? h('button', { type: 'button', class: 'primary', onclick: () => { mem.del('ph_order'); statusBox.hidden = true; } }, t('menu.order_again')) : ''));
    if (open) timer = setInterval(() => track(false), 5000);
  }

  // ---------------------------------------------------------------- Guest DJ: suggest a song
  function requestCard() {
    const name = h('input', { maxlength: 30, value: mem.get('ph_guest_name') || '', 'aria-label': t('menu.your_name'), placeholder: t('menu.your_name') });
    const text = h('input', { maxlength: 80, 'aria-label': t('menu.song'), placeholder: t('menu.song') });
    const msg = h('p', { class: 'msg', role: 'status' });
    return h('form', { class: 'card djcard', onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) { msg.className = 'msg error'; msg.textContent = t('menu.need_name'); name.focus(); return; }
      if (!text.value.trim()) { text.focus(); return; }
      try { await api('/api/requests', { method: 'POST', body: { name: name.value, text: text.value }, redirectOn401: false }); text.value = ''; msg.className = 'msg ok'; msg.textContent = t('menu.song_sent'); } catch (ex) { msg.className = 'msg error'; msg.textContent = ex.code === 'too_many_attempts' ? t('menu.slow_down') : t('menu.send_failed'); }
    } }, h('h2', {}, `🎧 ${t('menu.dj_title')}`), h('p', { class: 'muted' }, t('menu.dj_hint')), name, text, h('button', { class: 'primary' }, t('menu.song_send')), msg);
  }

  // ---------------------------------------------------------------- the menu itself
  const cats = [...new Set(data.drinks.map((d) => d.category))];
  const happy = PH.happyIds(data.agenda);
  main.replaceChildren(
    statusBox,
    ...[PH.agendaBanner(data.agenda)].filter(Boolean),
    h('div', { class: 'toolbar' }, h('button', { type: 'button', onclick: () => window.print() }, t('menu.print'))),
    ...cats.map((c) => [h('h2', {}, c), data.drinks.filter((d) => d.category === c).map((d) => h('div', { class: `item${d.available ? '' : ' na'}${happy.has(d.id) ? ' hh' : ''}` },
      d.image ? h('img', { src: d.image, alt: '', loading: 'lazy' }) : h('div', { class: 'em' }, d.emoji),
      h('div', { class: 'txt' }, h('h3', {}, happy.has(d.id) ? `🍹 ${d.name}` : d.name), h('p', {}, d.ingredients.join(' · ')),
        d.alcohol ? h('p', { class: 'u' }, t(d.alcohol.abv === null ? 'bar.units_only_short' : 'bar.units_menu', { units: PH.fmtNum(d.alcohol.units), abv: d.alcohol.abv === null ? '' : PH.fmtNum(d.alcohol.abv) })) : h('p', { class: 'u' }, t('bar.no_alcohol')),
        d.available ? '' : h('p', { class: 'u na' }, t('menu.unavailable'))),
      ordering && d.available ? stepper(d) : ''))]).flat(2),
    data.drinks.length ? '' : h('p', {}, t('menu.empty')),
    ...(data.requests ? [requestCard()] : []),
    h('p', { class: 'foot' }, t('menu.foot')),
    cartBar);
  updateCart();
  if (ordering) track(true); else mem.del('ph_order');
})();
