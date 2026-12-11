'use strict';

// Bar tools: stock list, pour counter, kegs and music. Used by bar.js; every dialog is a stone card on the navy bar.
window.BarTools = (() => {
  const { t, api, h, errorText, toast } = PH;

  function toolDialog(titleKey, body, onClose) {
    const dlg = h('dialog', { class: 'tool' });
    dlg.append(h('div', { class: 'head' }, h('h2', {}, t(titleKey)), h('button', { type: 'button', class: 'x', 'aria-label': t('common.close'), onclick: () => dlg.close() }, '×')), ...[body].flat());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); if (onClose) onClose(); });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }
  const fail = (ex) => toast(errorText(ex), true);

  // ---------------------------------------------------------------- stock
  async function openStock(done) {
    const grid = h('div', { class: 'togglegrid' });
    const search = h('input', { type: 'search', placeholder: t('bar.search'), 'aria-label': t('bar.search'), oninput: () => render() });
    let items = [];
    function render() {
      const q = search.value.trim().toLowerCase();
      grid.replaceChildren(...items.filter((i) => !q || i.key.includes(q)).map((i) => h('button', { type: 'button', class: i.out ? 'out' : '', onclick: async () => {
        try { await api('/api/stock', { method: 'PUT', body: { key: i.key, out: !i.out } }); i.out = !i.out; render(); } catch (ex) { fail(ex); }
      } }, i.key)));
    }
    try { items = (await api('/api/stock')).items; } catch (ex) { fail(ex); return; }
    toolDialog('stock.title', [h('p', { class: 'muted' }, t('stock.intro')), search, grid], done);
    render();
  }

  // ---------------------------------------------------------------- counter
  async function openCounter(data, done) {
    const box = h('div', {});
    function render() {
      const c = data.counters;
      const rows = data.drinks.filter((d) => c.byDrink[d.id]).sort((a, b) => c.byDrink[b.id] - c.byDrink[a.id]);
      box.replaceChildren(
        h('p', {}, h('strong', {}, t('counter.total', { n: c.total }))),
        rows.length ? h('table', { class: 'counttable' }, h('tbody', {}, rows.map((d) => h('tr', {}, h('td', {}, `${d.emoji} ${d.name}`), h('td', {}, String(c.byDrink[d.id])))))) : h('p', { class: 'muted' }, t('counter.empty')),
        h('div', { class: 'row', style: 'margin-top:1rem' },
          h('button', { type: 'button', onclick: async () => { try { data.counters = await api('/api/pours/undo', { method: 'POST', body: {} }); render(); } catch (ex) { toast(ex.code === 'nothing_to_undo' ? t('counter.nothing_undo') : errorText(ex), true); } } }, t('counter.undo')),
          h('button', { type: 'button', class: 'danger', onclick: async () => {
            if (!confirm(t('counter.reset_confirm'))) return;
            try { data.counters = await api('/api/pours/reset', { method: 'POST', body: {} }); render(); } catch (ex) { fail(ex); }
          } }, t('counter.reset'))));
    }
    render();
    toolDialog('counter.title', [box, h('p', { class: 'muted' }, t('counter.hint'))], done);
  }

  // ---------------------------------------------------------------- kegs (cards on the bar page)
  function kegCards(data, reload) {
    const hh = (ts) => new Date(ts).toLocaleTimeString(PH.getLang() === 'da' ? 'da-DK' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
    const act = (k, path, body) => async () => {
      try { Object.assign(k, await api(`/api/kegs/${k.id}/${path}`, { method: 'POST', body })); reload(true); } catch (ex) { fail(ex); }
    };
    return data.kegs.map((k) => {
      const pct = k.glassesTotal ? Math.round((k.glassesLeft / k.glassesTotal) * 100) : 0;
      const low = k.glassesLeft <= Math.max(2, Math.ceil(k.glassesTotal * 0.1));
      return h('div', { class: `keg${low ? ' low' : ''}` },
        h('h3', {}, `🍺 ${k.name}`),
        h('div', { class: 'meter', role: 'img', 'aria-label': `${pct}%` }, h('i', { style: `width:${pct}%` })),
        h('div', { class: 'info' }, t('keg.left', { n: k.glassesLeft, total: k.glassesTotal, cl: PH.fmtNum(k.glassCl) }), low ? ` · ${t('keg.low')}` : ''),
        h('div', { class: 'info' }, k.rinsedAt ? t('keg.rinsed', { time: hh(k.rinsedAt) }) : t('keg.not_rinsed')),
        h('div', { class: 'btns' },
          h('button', { type: 'button', class: 'big', onclick: act(k, 'pour', { delta: 1 }) }, t('keg.pour')),
          h('button', { type: 'button', 'aria-label': t('keg.undo'), onclick: act(k, 'pour', { delta: -1 }) }, '−1'),
          h('button', { type: 'button', onclick: act(k, 'action', { action: 'rinse' }) }, t('keg.rinse')),
          h('button', { type: 'button', onclick: () => { if (confirm(t('keg.new_confirm', { name: k.name }))) act(k, 'action', { action: 'new' })(); } }, t('keg.new'))),
        k.rinsedAt ? '' : h('div', { class: 'info', style: 'margin-top:.5rem' }, t('keg.check')));
    });
  }

  // ---------------------------------------------------------------- music (Sonos)
  async function openMusic(data) {
    const body = h('div', {});
    let info = null; let timer = null; let volTimer = null;
    const dlg = toolDialog('music.title', body, () => clearInterval(timer));

    const call = async (path, payload) => { try { return await api(path, { method: 'POST', body: payload || {} }); } catch (ex) { fail(ex); return null; } };
    const titleEl = h('div', { class: 't' }); const subEl = h('div', { class: 's' });
    const playBtn = h('button', { type: 'button', 'aria-label': 'play/pause' }, '⏯');
    const vol = h('input', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': t('music.volume') });
    const out = h('output', {});
    const setVol = (v) => { vol.value = v; out.textContent = String(v); };
    const refresh = (st) => {
      titleEl.textContent = st.title ? `${st.title}${st.artist ? ' – ' + st.artist : ''}` : t('music.nothing');
      subEl.textContent = `${st.rooms.join(' + ')} · ${t(st.state === 'PLAYING' ? 'music.playing' : 'music.paused')}`;
      playBtn.dataset.state = st.state;
      if (st.volume !== null && document.activeElement !== vol) setVol(st.volume);
    };
    const poll = async () => { try { refresh((await api('/api/music/status')).status); } catch { /* shown on next full load */ } };

    async function load() {
      body.replaceChildren(h('p', { class: 'muted' }, t('common.loading')));
      try { info = await api('/api/music'); } catch (ex) { body.replaceChildren(h('p', { class: 'error' }, errorText(ex))); return; }
      if (!info.configured) { body.replaceChildren(h('p', {}, t('music.not_configured'))); return; }
      if (!info.reachable) { body.replaceChildren(h('p', { class: 'error' }, t('music.unreachable')), h('button', { type: 'button', onclick: load }, t('music.retry'))); return; }
      vol.max = info.maxVolume;
      playBtn.onclick = async () => { if (await call('/api/music/control', { action: playBtn.dataset.state === 'PLAYING' ? 'pause' : 'play' })) setTimeout(poll, 400); };
      const step = (d) => () => { setVol(Math.max(0, Math.min(info.maxVolume, Number(vol.value) + d))); commit(); };
      const commit = () => { clearTimeout(volTimer); volTimer = setTimeout(() => call('/api/music/volume', { volume: Number(vol.value) }), 150); };
      vol.oninput = () => { out.textContent = vol.value; commit(); };
      body.replaceChildren(...[
        h('div', { class: 'nowplaying' }, h('div', { class: 's' }, subEl), h('div', { class: 't' }, titleEl)),
        h('div', { class: 'transport' },
          h('button', { type: 'button', 'aria-label': t('music.previous'), onclick: async () => { if (await call('/api/music/control', { action: 'previous' })) setTimeout(poll, 600); } }, '⏮'),
          playBtn,
          h('button', { type: 'button', 'aria-label': t('music.next'), onclick: async () => { if (await call('/api/music/control', { action: 'next' })) setTimeout(poll, 600); } }, '⏭')),
        h('div', { class: 'volume' }, h('button', { type: 'button', 'aria-label': '−', onclick: step(-5) }, '−'), vol, h('button', { type: 'button', 'aria-label': '+', onclick: step(5) }, '+'), out),
        data.scenes.length ? [h('h3', {}, t('music.scenes')), h('div', { class: 'scenegrid' }, data.scenes.map((s) => h('button', { type: 'button', onclick: async () => {
          if (await call(`/api/scenes/${s.id}/activate`)) { toast(t('music.scene_on', { name: s.name })); setTimeout(poll, 800); }
        } }, `${s.emoji} ${s.name}`)))] : '',
        h('h3', {}, t('music.favorites')),
        info.favorites.length ? h('div', { class: 'favgrid' }, info.favorites.map((f) => h('button', { type: 'button', onclick: async () => { if (await call('/api/music/play', { id: f.id })) { toast(t('music.started', { name: f.title })); setTimeout(poll, 1200); } } }, f.title)))
          : h('p', { class: 'muted' }, t('music.no_favorites'))].flat());
      refresh(info.status);
      timer = setInterval(() => { if (dlg.open) poll(); }, 5000);
    }
    await load();
  }

  // ---------------------------------------------------------------- guest orders
  const ago = (ts) => { const m = Math.max(0, Math.round((Date.now() - ts) / 60000)); return m < 1 ? t('orders.now') : t('orders.min_ago', { n: m }); };
  // a small ticket that prints well on a receipt printer (80 mm) or a normal one
  function printTicket(o) {
    const w = window.open('', '_blank', 'width=360,height=520');
    if (!w) return;
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    w.document.write(`<!doctype html><meta charset="utf-8"><title>#${o.id}</title><style>body{font:16px/1.35 system-ui,sans-serif;margin:8px;width:72mm}h1{font-size:22px;margin:0 0 4px}.q{font-size:20px;font-weight:700}.n{border:1px dashed #000;padding:4px;margin-top:8px}</style><h1>#${o.id} ${esc(o.name)}${o.table ? ` · ${esc(o.table)}` : ''}</h1>${o.items.map((i) => `<div class="q">${i.qty}× ${esc(i.name)}</div>`).join('')}${o.note ? `<div class="n">${esc(o.note)}</div>` : ''}<div>${new Date(o.createdAt).toLocaleTimeString()}</div>`);
    w.document.close(); w.focus(); setTimeout(() => { w.print(); w.close(); }, 250);
  }
  async function openRequests() {
    const box = h('div', {});
    let timer = null;
    const set = async (id, status) => { try { draw((await api(`/api/requests/${id}`, { method: 'PUT', body: { status } })).requests); } catch (ex) { fail(ex); } };
    const draw = (list) => box.replaceChildren(...(list.length ? list.map((r) => h('div', { class: `ord st-${r.status === 'approved' ? 'preparing' : 'new'}` }, h('div', { class: 'top' }, h('strong', {}, r.text), h('span', { class: 'muted' }, r.name), h('span', { class: 'st' }, t(`requests.st_${r.status}`))),
      h('div', { class: 'btns' }, r.status === 'new' ? h('button', { type: 'button', class: 'primary', onclick: () => set(r.id, 'approved') }, t('requests.approve')) : h('button', { type: 'button', class: 'primary', onclick: () => set(r.id, 'played') }, t('requests.played')), h('button', { type: 'button', onclick: () => set(r.id, 'rejected') }, t('requests.reject'))))) : [h('p', { class: 'muted' }, t('requests.none'))]));
    const poll = async () => { try { draw((await api('/api/requests')).requests); } catch { /* keep */ } };
    toolDialog('requests.title', [h('p', { class: 'muted' }, t('requests.hint')), box], () => clearInterval(timer));
    await poll();
    timer = setInterval(poll, 5000);
  }
  async function openOrders(initial, onChange) {
    const box = h('div', {});
    let timer = null;
    let list = initial;
    const set = async (o, status) => {
      let reason = '';
      if (status === 'cancelled') { reason = window.prompt(t('orders.reject_reason'), ''); if (reason === null) return; }
      try { const r = await api(`/api/orders/${o.id}`, { method: 'PUT', body: { status, version: o.version, reason } }); list = r.orders; onChange(list, r.counters); render(); } catch (ex) { fail(ex); await refresh(); }
    };
    const btn = (label, o, status, primary) => h('button', { type: 'button', class: primary ? 'primary' : '', onclick: () => set(o, status) }, label);
    // orders for the same table are shown together, with the drinks added up
    const sumItems = (os) => { const m = new Map(); for (const o of os) for (const i of o.items) m.set(i.name, (m.get(i.name) || 0) + i.qty); return [...m].map(([n, q]) => `${q}× ${n}`).join(', '); };
    function grouped() {
      const byTable = new Map();
      for (const o of list) if (o.table) byTable.set(o.table, [...(byTable.get(o.table) || []), o]);
      const done = new Set(); const out = [];
      for (const o of list) {
        if (done.has(o.id)) continue;
        const g = o.table ? byTable.get(o.table) : null;
        if (g && g.length > 1) { g.forEach((x) => done.add(x.id)); out.push(h('div', { class: 'tablegroup' }, h('div', { class: 'tghead' }, `${t('orders.table_group', { table: o.table, n: g.length })}: `, h('strong', {}, sumItems(g))), ...g.map(card))); } else out.push(card(o));
      }
      return out;
    }
    const claimBtn = (o) => h('button', { type: 'button', onclick: async () => { try { list = (await api(`/api/orders/${o.id}/claim`, { method: 'POST', body: {} })).orders; onChange(list); render(); } catch (ex) { await refresh(); if (ex.code === 'already_claimed') alert(t('error.already_claimed')); } } }, o.claimedBy ? t('orders.release') : t('orders.claim'));
    const card = (o) => h('div', { class: `ord st-${o.status}` },
        h('div', { class: 'top' }, h('strong', {}, `#${o.id} ${o.name}`), o.table ? h('span', { class: 'badge' }, o.table) : '', h('span', { class: 'muted' }, ago(o.createdAt)), h('span', { class: 'st' }, t(`orders.st_${o.status}`))),
        h('div', { class: 'lines' }, o.items.map((i) => h('div', {}, `${i.qty}× ${i.name}`))),
        o.note ? h('div', { class: 'ordnote' }, `📝 ${o.note}`) : '',
        o.claimedBy ? h('div', { class: 'muted' }, t('orders.claimed_by', { name: o.claimedBy })) : '',
        h('div', { class: 'btns' },
          ['new', 'preparing'].includes(o.status) ? claimBtn(o) : '',
          o.status === 'new' ? [btn(t('orders.start'), o, 'preparing'), btn(t('orders.ready'), o, 'ready', true), btn(t('orders.cancel'), o, 'cancelled')] : '',
          o.status === 'preparing' ? [btn(t('orders.ready'), o, 'ready', true), btn(t('orders.cancel'), o, 'cancelled')] : '',
          o.status === 'ready' ? [btn(t('orders.delivered'), o, 'done', true), btn(t('orders.back'), o, 'preparing')] : '',
          h('button', { type: 'button', onclick: () => printTicket(o) }, `🖨 ${t('orders.print')}`)));
    // "only mine": the orders I have taken plus the ones nobody has taken yet
    let mine = false;
    const mineBox = h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { mine = e.target.checked; render(); } }), h('span', {}, t('orders.only_mine')));
    function render() {
      const shown = mine ? list.filter((o) => !o.claimedBy || o.claimedBy === BarTools.me) : list;
      const all = list; list = shown;
      const nodes = shown.length ? grouped() : [h('p', { class: 'muted' }, t('orders.none'))];
      list = all;
      box.replaceChildren(...nodes);
    }
    async function refresh() { try { list = (await api('/api/orders')).orders; onChange(list); render(); } catch { /* the badge keeps the last value */ } }
    render();
    toolDialog('orders.title', [h('p', { class: 'muted' }, t('orders.hint')), mineBox, box], () => clearInterval(timer));
    timer = setInterval(refresh, 5000);
    refresh();
  }

  // ---------------------------------------------------------------- alarms
  function openAlerts(list) {
    const since = (ts) => { const m = Math.max(0, Math.round((Date.now() - ts) / 60000)); return m < 1 ? t('orders.now') : t('orders.min_ago', { n: m }); };
    toolDialog('alerts.title', [h('p', { class: 'muted' }, t('alerts.hint')), list.length ? h('div', {}, list.map((a) => h('div', { class: `ord al-${a.severity}` },
      h('div', { class: 'top' }, h('strong', {}, a.message), h('span', { class: 'muted' }, since(a.firstAt))))))
      : h('p', { class: 'muted' }, t('alerts.none'))]);
  }

  return { openStock, openCounter, kegCards, openMusic, openOrders, openRequests, openAlerts };
})();
