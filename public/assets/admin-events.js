'use strict';

// Events tab: parties with their own drink list, the guest menu (QR code, print) and the pour statistics.
ADMIN.register('events', 'tab.events', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const list = h('div', {});
  const stats = h('div', {});
  let drinks = [];
  let editing = null;

  const f = {
    name: h('input', { maxlength: 80, required: true }),
    date: h('input', { type: 'date' }),
    note: h('input', { maxlength: 300 }),
  };
  const drinkBox = h('div', { class: 'checklist' });
  const err = h('p', { class: 'error', role: 'alert' });
  const dlg = h('dialog', {}, h('form', { method: 'dialog', onsubmit: save },
    h('h2', {}, t('events.edit')),
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, t('events.name')), f.name), h('div', {}, h('label', {}, t('events.date')), f.date)),
    h('label', {}, t('events.note')), f.note,
    h('label', {}, t('events.drinks')), h('p', { class: 'muted' }, t('events.drinks_hint')), drinkBox, err,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dlg.close() }, t('common.cancel')), h('button', { class: 'primary', type: 'submit' }, t('common.save')))));

  function edit(ev) {
    editing = ev; err.textContent = '';
    f.name.value = ev ? ev.name : ''; f.date.value = ev ? ev.date : ''; f.note.value = ev ? ev.note : '';
    drinkBox.replaceChildren(...drinks.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: d.id, checked: !!ev && ev.drinkIds.includes(d.id) }), h('span', {}, `${d.emoji} ${d.name}`))));
    dlg.showModal(); f.name.focus();
  }
  async function save(e) {
    e.preventDefault();
    const body = { name: f.name.value, date: f.date.value, note: f.note.value, drinkIds: [...drinkBox.querySelectorAll('input:checked')].map((i) => i.value) };
    try {
      if (editing) await api(`/api/events/${editing.id}`, { method: 'PUT', body }); else await api('/api/events', { method: 'POST', body });
      dlg.close(); await load();
    } catch (ex) { err.textContent = ex.code === 'invalid_date' ? t('error.invalid_date') : errorText(ex); }
  }
  const run = async (fn) => { try { await fn(); await load(); } catch (ex) { msg.className = 'msg error'; msg.textContent = errorText(ex); } };

  const ordMsg = h('p', { class: 'msg', role: 'status' });
  async function ordersCard() {
    const [st, tb] = await Promise.all([api('/api/settings'), api('/api/tables')]);
    const en = h('input', { type: 'checkbox', checked: st.ordersEnabled });
    const req = h('input', { type: 'checkbox', checked: st.requireTable });
    const tables = h('textarea', { class: 'tall', maxlength: 1300, placeholder: 'Bord 1\nBord 2' }, tb.tables.join('\n'));
    const url = h('input', { type: 'url', maxlength: 200, value: st.qrUrl, placeholder: 'http://192.168.1.10:8090' });
    const say = (cls, text) => { ordMsg.className = `msg ${cls}`; ordMsg.textContent = text; };
    const saveBtn = h('button', { class: 'primary', type: 'button', onclick: async () => {
      try {
        await api('/api/tables', { method: 'PUT', body: { tables: tables.value.split('\n').map((x) => x.trim()).filter(Boolean) } });
        await ADMIN.saveSettings({ ordersEnabled: en.checked, requireTable: req.checked, qrUrl: url.value.trim() });
        say('ok', t('orders.cfg_saved'));
        await load();
      } catch (ex) { say('error', errorText(ex)); }
    } }, t('common.save'));
    return h('div', { class: 'card' }, h('h3', {}, t('orders.cfg_title')), h('p', { class: 'muted' }, t('orders.cfg_intro')),
      h('label', { class: 'check' }, en, h('span', {}, t('orders.cfg_enable'))),
      h('label', { class: 'check' }, req, h('span', {}, t('orders.cfg_table'))),
      h('label', {}, t('orders.cfg_tables')), tables,
      h('label', {}, t('orders.cfg_url')), url, h('p', { class: 'muted' }, t('orders.cfg_url_hint')),
      h('div', { class: 'row' }, saveBtn), ordMsg);
  }

  async function load() {
    const [{ events, active, menuUrl }, dr] = await Promise.all([api('/api/events'), api('/api/drinks')]);
    drinks = dr.drinks.filter((d) => d.active);
    const qr = h('div', { class: 'card qrbox' }, h('img', { src: QR.svgUri(menuUrl), alt: t('events.qr_alt') }),
      h('div', {}, h('h3', {}, t('events.menu_title')), h('p', { class: 'muted' }, t('events.menu_hint')), h('p', {}, h('code', {}, menuUrl)),
        h('p', { class: 'row' }, h('a', { class: 'btn', href: '/menu', target: '_blank', rel: 'noopener' }, t('events.menu_open')))));
    list.replaceChildren(qr, await ordersCard(), events.length ? h('div', { class: 'card', style: 'overflow-x:auto' }, h('table', {},
      h('thead', {}, h('tr', {}, ['events.name', 'events.date', 'events.drinks'].map((k) => h('th', {}, t(k))), h('th', {}))),
      h('tbody', {}, events.map((ev) => h('tr', {},
        h('td', {}, h('strong', {}, ev.name), ' ', ev.id === active ? h('span', { class: 'badge' }, t('events.active')) : ''), h('td', {}, ev.date || '–'),
        h('td', {}, ev.drinkIds.length ? String(ev.drinkIds.length) : t('events.all')),
        h('td', { class: 'actions' },
          ev.id === active ? h('button', { onclick: () => run(() => api('/api/events/active', { method: 'PUT', body: { id: null } })) }, t('events.deactivate'))
            : h('button', { class: 'primary', onclick: () => run(() => api('/api/events/active', { method: 'PUT', body: { id: ev.id } })) }, t('events.activate')),
          h('button', { onclick: () => edit(ev) }, t('common.edit')),
          h('button', { class: 'danger', onclick: () => { if (confirm(t('events.delete_confirm', { name: ev.name }))) run(() => api(`/api/events/${ev.id}`, { method: 'DELETE' })); } }, t('common.delete'))))))))
      : h('p', { class: 'muted' }, t('events.none')));

    const sel = h('select', { 'aria-label': t('events.stats_for'), onchange: () => loadStats(sel.value) },
      h('option', { value: 'all' }, t('events.stats_all')), events.map((ev) => h('option', { value: ev.id }, ev.name)));
    stats.replaceChildren(h('h2', {}, t('events.stats')), h('div', { class: 'card' }, sel, h('div', { id: 'statsbody' })));
    loadStats('all');
  }
  async function loadStats(ev) {
    const s = await api(`/api/stats?event=${encodeURIComponent(ev)}`);
    document.getElementById('statsbody').replaceChildren(
      h('p', {}, h('strong', {}, t('events.stats_total', { n: s.total })), s.total ? ` · ${t('events.stats_units', { n: PH.fmtNum(s.units) })}` : ''),
      s.byDrink.length ? h('table', {}, h('tbody', {}, s.byDrink.map((d) => h('tr', {}, h('td', {}, d.name), h('td', {}, String(d.count)), h('td', { class: 'muted' }, d.units ? `${PH.fmtNum(d.units)} ${t('drinks.units')}` : ''))))) : h('p', { class: 'muted' }, t('counter.empty')),
      s.byBartender && s.byBartender.length > 1 ? [h('h3', {}, t('events.stats_bartenders')), h('table', {}, h('tbody', {}, s.byBartender.map((b) => h('tr', {}, h('td', {}, b.name), h('td', {}, String(b.count))))))] : '',
      s.byHour && s.byHour.length ? [h('h3', {}, t('events.stats_hours')), h('div', { class: 'hourbars', role: 'img', 'aria-label': t('events.stats_hours') }, (() => { const max = Math.max(...s.byHour.map((x) => x.count)); return s.byHour.map((x) => h('div', { class: 'hbar', title: `${String(x.hour).padStart(2, '0')}:00 – ${x.count}` }, h('i', { style: `height:${Math.max(4, Math.round((x.count / max) * 100))}%` }), h('span', {}, String(x.hour).padStart(2, '0')))); })())] : '',
      s.perHour && s.perHour.length ? [h('h3', {}, t('events.stats_perhour')), h('table', {}, h('tbody', {}, s.perHour.map((b) => h('tr', {}, h('td', {}, b.name), h('td', {}, t('events.stats_perhour_row', { perHour: PH.fmtNum(b.perHour), n: b.count, hours: PH.fmtNum(b.hours) }))))))] : '',
      s.byCategory && s.byCategory.length > 1 ? [h('h3', {}, t('events.stats_categories')), h('table', {}, h('tbody', {}, s.byCategory.map((c) => h('tr', {}, h('td', {}, c.name), h('td', {}, String(c.count))))))] : '',
      s.avgWaitMin !== null && s.avgWaitMin !== undefined ? h('p', {}, t('events.stats_wait', { n: PH.fmtNum(s.avgWaitMin) })) : '',
      s.corrections ? h('p', { class: 'muted' }, t('events.stats_corrections', { n: s.corrections })) : '',
      h('p', {}, h('a', { class: 'btn', href: `/api/stats/export.csv?event=${encodeURIComponent(ev)}`, download: '' }, t('events.stats_csv'))),
      h('p', { class: 'muted' }, t('events.stats_hint')));
  }

  box.replaceChildren(h('div', { class: 'row between' }, h('h2', {}, t('events.title')), h('button', { class: 'primary', onclick: () => edit(null) }, t('events.new'))),
    h('p', { class: 'muted' }, t('events.intro')), msg, list, stats, dlg);
  await load();
});
