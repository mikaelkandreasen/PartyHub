'use strict';

(async () => {
  const { t, api, h, errorText, toast } = PH;
  await PH.initI18n();
  const topbar = document.getElementById('topbar');
  const stage = document.getElementById('stage');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

  let data = null;
  let cat = '';
  let query = '';
  let portions = 1;
  let current = null;
  let offline = false;

  // ---- scaling of "5 cl white rum" for batches: the leading number is multiplied, everything else is kept
  const num = (s) => parseFloat(String(s).replace(',', '.'));
  const fmt = (n) => PH.fmtNum(Math.round(n * 100) / 100);
  function scaleLine(line, k) {
    const m = /^(\d+(?:[.,]\d+)?)(\s+.*)$/.exec(line);
    if (!m || k === 1) return line;
    const total = num(m[1]) * k;
    let out = `${fmt(total)}${m[2]}`;
    if (/^\s+cl\b/i.test(m[2]) && total >= 100) out += ` (${fmt(total / 100)} l)`;
    return out;
  }
  const alcoholText = (a) => (a ? t(a.abv === null ? 'bar.units_only' : 'bar.units', { units: PH.fmtNum(a.units), abv: a.abv === null ? '' : PH.fmtNum(a.abv) }) : t('bar.no_alcohol'));

  // ---- top bar: logo, quick links with status dot, counter, music, stock, fullscreen, admin
  const fsBtn = h('button', { type: 'button', onclick: () => {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {});
  } }, t('bar.fullscreen'));
  document.addEventListener('fullscreenchange', () => { fsBtn.textContent = document.fullscreenElement ? t('bar.exit_fullscreen') : t('bar.fullscreen'); });
  const linksBox = h('span', { class: 'row', style: 'gap:.5rem' });
  const counterBtn = h('button', { type: 'button', onclick: () => BarTools.openCounter(data, () => { renderTiles(); renderTopCounter(); }) });
  const musicBtn = h('button', { type: 'button', hidden: true, onclick: () => BarTools.openMusic(data) }, '🎵 ' + t('bar.music'));
  const ordersBtn = h('button', { type: 'button', hidden: true, onclick: () => BarTools.openOrders(orders, setOrders) });
  const alertsBtn = h('button', { type: 'button', class: 'alert', hidden: true, onclick: () => BarTools.openAlerts(alerts) });
  const requestsBtn = h('button', { type: 'button', hidden: true, onclick: () => BarTools.openRequests() }, '🎧 ' + t('requests.title'));
  const queueChip = h('span', { class: 'who', hidden: true, title: '' });
  const whoChip = h('span', { class: 'who', hidden: true });
  const stockBtn = h('button', { type: 'button', onclick: () => BarTools.openStock(() => load(true)) }, '📦 ' + t('bar.stock'));
  topbar.append(
    h('span', { class: 'brand' }, h('img', { class: 'brandlogo', src: '/brand/SAEM_logo_reverse.svg', alt: 'SAEM' }), h('span', { class: 'product' }, t('app.name'))),
    linksBox, alertsBtn, ordersBtn, requestsBtn, musicBtn, stockBtn, counterBtn, queueChip, whoChip, fsBtn,
    h('a', { id: 'adm', class: 'btn', href: '/login?next=/admin&back=/bar' }, t('bar.admin')));
  const offlineBar = h('div', { class: 'offline', hidden: true, role: 'status' }, t('bar.offline'));
  topbar.after(offlineBar);
  // ---- guest orders: a badge with the open orders, and a beep when a new one arrives
  let orders = [];
  let lastFresh = null;
  let audio = null;
  document.addEventListener('pointerdown', () => { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* no sound */ } }, { once: true });
  function beep() {
    try {
      if (!audio) return;
      [0, 0.22].forEach((at) => { const o = audio.createOscillator(); const g = audio.createGain(); o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(audio.destination); o.start(audio.currentTime + at); o.stop(audio.currentTime + at + 0.14); });
    } catch { /* no sound */ }
  }
  function setOrders(list, counters) {
    orders = list;
    if (counters && data) { data.counters = counters; renderTopCounter(); renderTiles(); }
    const fresh = list.filter((o) => o.status === 'new').length;
    if (lastFresh !== null && fresh > lastFresh) { beep(); toast(t('orders.new_toast', { n: fresh })); }
    lastFresh = fresh;
    ordersBtn.textContent = `🧾 ${t('bar.orders')}${list.length ? ` (${list.length})` : ''}`;
    ordersBtn.classList.toggle('alert', fresh > 0);
  }
  // ---- alarms (monitoring): a red button with a number, and a beep when a new critical one appears
  let alerts = [];
  let knownAlerts = null;
  function setAlerts(list) {
    alerts = list;
    const ids = new Set(list.map((a) => a.id));
    if (knownAlerts && list.some((a) => !knownAlerts.has(a.id))) { toast(list.find((a) => !knownAlerts.has(a.id)).message, true); if (list.some((a) => !knownAlerts.has(a.id) && a.severity === 'critical')) beep(); }
    knownAlerts = ids;
    alertsBtn.hidden = !list.length;
    alertsBtn.textContent = `⚠ ${list.length}`;
    alertsBtn.classList.toggle('crit', list.some((a) => a.severity === 'critical'));
  }
  async function pollOrders() {
    try { setAlerts((await api('/api/alerts', { redirectOn401: false })).alerts); } catch { /* offline: keep the last list */ }
    if (!data || !data.ordering) { ordersBtn.hidden = true; return; }
    ordersBtn.hidden = false;
    try { setOrders((await api('/api/orders', { redirectOn401: false })).orders); } catch { /* offline: keep the last list */ }
  }
  const renderTopCounter = () => { counterBtn.textContent = `🍹 ${data ? data.counters.total : 0}`; };

  // ---- recipe dialog
  const dlg = h('dialog', { class: 'recipe' });
  document.body.append(dlg);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  // Drinks made while the connection is down are kept on this device and sent when it is back (once each).
  const QKEY = 'ph_pour_queue';
  const readQueue = () => { try { return JSON.parse(localStorage.getItem(QKEY) || '[]'); } catch { return []; } };
  const writeQueue = (q) => { try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch { /* private mode: in memory only */ } queueChip.textContent = `⏳ ${q.reduce((n, p) => n + p.count, 0)}`; queueChip.hidden = !q.length; };
  const nonceOf = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  let flushing = false;
  async function flushQueue() {
    if (flushing) return;
    flushing = true;
    try {
      let q = readQueue();
      while (q.length) {
        try { data.counters = await api('/api/pours', { method: 'POST', body: q[0], redirectOn401: false }); } catch (ex) {
          if (ex instanceof TypeError || ex.status >= 500) break;      // still offline: try again later
          if (ex.status === 401) break;                               // signed out: keep them until sign-in
        }
        q = readQueue().slice(1); writeQueue(q);                     // sent, or rejected for good (e.g. the drink was deleted)
        renderTopCounter(); renderTiles();
      }
    } finally { flushing = false; }
  }
  setInterval(flushQueue, 10000);
  writeQueue(readQueue());
  async function pour(d) {
    const body = { drinkId: d.id, count: portions, nonce: nonceOf(), at: Date.now() };
    try {
      data.counters = await api('/api/pours', { method: 'POST', body, redirectOn401: false });
      renderTopCounter(); renderTiles();
      toast(t('bar.poured', { name: d.name, n: portions }));
    } catch (ex) {
      if (ex instanceof TypeError) {
        writeQueue([...readQueue(), body]);
        data.counters = { ...data.counters, total: data.counters.total + portions, byDrink: { ...data.counters.byDrink, [d.id]: (data.counters.byDrink[d.id] || 0) + portions } };
        renderTopCounter(); renderTiles();
        toast(t('bar.saved_offline', { name: d.name, n: portions }));
      } else if (ex.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; } else toast(errorText(ex), true);
    }
  }
  function renderRecipe() {
    const d = current;
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': t('bar.portions') }, h('span', { class: 'lbl' }, t('bar.portions')),
      [1, 2, 4, 8].map((k) => h('button', { type: 'button', 'aria-pressed': String(k === portions), onclick: () => { portions = k; renderRecipe(); } }, `×${k}`)));
    dlg.replaceChildren(...[
      d.image ? h('img', { class: 'photo', src: d.image, alt: '' }) : '',
      h('div', { class: 'head' }, h('span', { class: 'emoji' }, d.emoji), h('h2', {}, d.name),
        h('button', { type: 'button', class: 'x', 'aria-label': t('common.close'), onclick: () => dlg.close() }, '×')),
      d.missing.length ? h('p', { class: 'warn' }, t('bar.missing', { list: d.missing.join(', ') })) : '',
      d.glass ? h('p', { class: 'meta' }, h('b', {}, t('bar.glass')), d.glass) : '',
      d.garnish ? h('p', { class: 'meta' }, h('b', {}, t('bar.garnish')), d.garnish) : '',
      h('p', { class: 'meta abvline' }, h('b', {}, t('bar.alcohol')), alcoholText(d.alcohol)),
      seg,
      h('h3', {}, t('bar.ingredients')),
      h('ul', { class: 'ingr' }, d.ingredients.map((l) => h('li', {}, scaleLine(l, portions)))),
      d.steps.length ? [h('h3', {}, t('bar.steps')), h('ol', { class: 'steps' }, d.steps.map((s) => h('li', {}, s)))] : '',
      d.note ? [h('h3', {}, t('bar.note')), h('p', {}, d.note)] : '',
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'primary', onclick: () => pour(d) }, portions > 1 ? t('bar.made_n', { n: portions }) : t('bar.made')),
        h('button', { type: 'button', onclick: () => dlg.close() }, t('common.close')))].flat());
  }
  function open(d) { current = d; portions = 1; renderRecipe(); dlg.showModal(); }

  // ---- menu
  const evName = h('span', { class: 'evname' });
  const title = h('div', { class: 'titlerow' }, h('h1', {}, t('bar.title')), evName);
  const kegBox = h('div', { class: 'kegs' });
  const search = h('input', { type: 'search', placeholder: t('bar.search'), 'aria-label': t('bar.search'), autocomplete: 'off', oninput: (e) => { query = e.target.value.trim().toLowerCase(); renderTiles(); } });
  const agendaBox = h('div', {});
  const tiles = h('div', { class: 'tiles' });
  const empty = h('p', { class: 'empty', hidden: true }, t('bar.empty'));
  const webBox = h('div', { class: 'websearch', hidden: true });
  stage.replaceChildren(title, agendaBox, kegBox, h('div', { class: 'filters', id: 'filters' }), tiles, empty, webBox);

  // ---- online cocktail search: when nothing in the own list matches, look the name up in TheCocktailDB (through the server)
  let webTimer = null; let webSeq = 0;
  function webReset() { clearTimeout(webTimer); webSeq += 1; webBox.hidden = true; webBox.replaceChildren(); }
  function webRecipe(c) {
    return h('details', { class: 'webdrink' },
      h('summary', {}, h('strong', {}, c.name), c.category || c.glass ? h('span', { class: 'muted' }, ` · ${[c.category, c.glass].filter(Boolean).join(' · ')}`) : ''),
      h('ul', {}, c.ingredients.map((i) => h('li', {}, i.measure ? `${i.measure} ${i.name}` : i.name))),
      c.instructions ? h('p', {}, c.instructions) : '');
  }
  async function webSearch(q) {
    const seq = ++webSeq;
    webBox.hidden = false;
    webBox.replaceChildren(h('p', { class: 'muted' }, t('bar.web_searching', { q })));
    let res;
    try { res = await api(`/api/cocktails/search?q=${encodeURIComponent(q)}`); } catch (ex) {
      if (seq !== webSeq) return;
      webBox.replaceChildren(h('p', { class: 'muted' }, t('bar.web_failed')), h('button', { type: 'button', onclick: () => webSearch(q) }, t('bar.web_retry')));
      return;
    }
    if (seq !== webSeq) return;
    webBox.replaceChildren(h('h3', {}, t('bar.web_title', { q })),
      ...(res.results.length ? [h('div', {}, ...res.results.map(webRecipe)), h('p', { class: 'muted small' }, t('bar.web_source'))] : [h('p', { class: 'muted' }, t('bar.web_none', { q }))]));
  }
  function webMaybe(noMatch) {
    clearTimeout(webTimer);
    if (!noMatch || !data.onlineSearch || query.length < 3) { webReset(); return; }
    webBox.hidden = false;
    webBox.replaceChildren(h('button', { type: 'button', onclick: () => webSearch(query) }, `🌐 ${t('bar.web_search', { q: query })}`));
    const q = query;
    webTimer = setTimeout(() => { if (q === query) webSearch(q); }, 700);
  }

  function renderChips() {
    const cats = [...new Set(data.drinks.map((d) => d.category))];
    const chips = [['', t('bar.all')], ...cats.map((c) => [c, c])];
    if (data.event && data.event.drinkIds.length) chips.unshift(['__event', `🎉 ${data.event.name}`]);
    document.getElementById('filters').replaceChildren(
      ...chips.map(([val, label]) => h('button', { type: 'button', class: `chip${cat === val ? ' on' : ''}`, onclick: () => { cat = val; renderChips(); renderTiles(); } }, label)),
      search);
  }
  function renderTiles() {
    const ev = data.event;
    const list = data.drinks.filter((d) => (cat === '__event' ? ev.drinkIds.includes(d.id) : !cat || d.category === cat)
      && (!query || `${d.name} ${d.ingredients.join(' ')}`.toLowerCase().includes(query)));
    const hh = PH.happyIds(data.agenda);
    tiles.replaceChildren(...list.map((d) => {
      const n = data.counters.byDrink[d.id];
      return h('button', { type: 'button', class: `tile${d.missing.length ? ' out' : ''}${hh.has(d.id) ? ' hh' : ''}`, onclick: () => open(d) },
        hh.has(d.id) ? h('span', { class: 'hhstar', title: 'Happy hour' }, '🍹') : '',
        n ? h('span', { class: 'count' }, String(n)) : '',
        d.image ? h('img', { class: 'thumb', src: d.image, alt: '', loading: 'lazy' }) : h('span', { class: 'emoji' }, d.emoji),
        h('span', { class: 'name' }, d.name),
        d.missing.length ? h('span', { class: 'miss' }, t('bar.missing_short', { list: d.missing.join(', ') })) : h('span', { class: 'cat' }, d.category),
        d.alcohol ? h('span', { class: 'abv' }, t('bar.units_short', { units: PH.fmtNum(d.alcohol.units) })) : '');
    }));
    empty.hidden = list.length > 0;
    webMaybe(list.length === 0);
  }
  function renderLinks(status) {
    linksBox.replaceChildren(...data.links.map((l) => {
      const s = status && status.find((x) => x.label === l.label);
      return h('a', { class: 'btn link', href: l.url, target: '_blank', rel: 'noopener' }, h('span', { class: `dot${s ? (s.up ? ' up' : ' down') : ''}`, title: s ? t(s.up ? 'bar.link_up' : 'bar.link_down') : '' }), `${l.icon} ${l.label}`);
    }));
  }
  function renderAll() {
    renderTopCounter();
    musicBtn.hidden = !data.musicConfigured;
    evName.textContent = data.event ? `🎉 ${data.event.name}` : '';
    agendaBox.replaceChildren(...[PH.agendaBanner(data.agenda)].filter(Boolean));
    kegBox.replaceChildren(...BarTools.kegCards(data, load));
    kegBox.hidden = !data.kegs.length;
    kegBox.classList.toggle('many', data.kegs.length > 3);
    renderLinks(lastStatus);
    renderChips(); renderTiles();
    pollOrders();
  }

  // ---- data: reloaded now and then; if the network is gone the last copy stays on screen
  let lastStatus = null;
  async function load(force) {
    if (!force && (dlg.open || document.querySelector('dialog.tool[open]'))) return;
    try {
      const fresh = await api('/api/bar', { redirectOn401: false });
      if (!data) cat = fresh.event && fresh.event.drinkIds.length ? '__event' : '';
      data = fresh;
      BarTools.me = fresh.bartender || ''; requestsBtn.hidden = !fresh.requestsOn; whoChip.textContent = `👤 ${fresh.bartender || ''}`; whoChip.hidden = !fresh.bartender;
      offline = false; offlineBar.hidden = true; flushQueue();
      renderAll();
    } catch (ex) {
      if (ex.status === 401) { location.href = '/login?next=%2Fbar&mode=bar'; return; }
      if (!data) { stage.replaceChildren(h('p', { class: 'error' }, errorText(ex))); return; }
      offline = true; offlineBar.hidden = false;
    }
  }
  async function loadStatus() {
    if (!data) return;
    try { lastStatus = (await api('/api/bar/status', { redirectOn401: false })).links; renderLinks(lastStatus); } catch { /* dots stay grey */ }
  }
  await load(true);
  if (!data) return;
  loadStatus();
  setInterval(() => load(false), 60000);
  setInterval(loadStatus, 30000);
  setInterval(pollOrders, 20000);
  // instant updates: the server says when orders change; polling stays as a slow fallback
  try { const es = new EventSource('/api/stream'); es.addEventListener('change', (e) => { if (e.data === 'orders') pollOrders(); }); } catch { /* polling only */ }

  // ---- keep the screen awake while the bar is open
  let wake = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch { /* not allowed (no HTTPS) or not supported */ }
  }
  document.addEventListener('visibilitychange', () => { if (!wake) keepAwake(); });
  keepAwake();

  // ---- inactivity: back to the start page after 1 minute; lock with the bartender PIN after "lockMinutes"
  let last = Date.now();
  let locked = false;
  const touch = () => { last = Date.now(); };
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, touch, true);

  function lock() {
    locked = true;
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    let pin = '';
    const dots = h('div', { class: 'pin', 'aria-live': 'polite' });
    const err = h('div', { class: 'err', role: 'alert' });
    const show = () => { dots.textContent = '•'.repeat(pin.length) || ' '; };
    async function submit() {
      try {
        const r = await api('/api/bar/unlock', { method: 'POST', body: { pin }, redirectOn401: false });
        if (r.name) { whoChip.textContent = `👤 ${r.name}`; whoChip.hidden = false; }
        overlay.remove(); locked = false; touch(); load(true);
      } catch (ex) { err.textContent = ex.code === 'wrong_pin' ? t('lock.wrong') : errorText(ex); pin = ''; show(); }
    }
    const key = (k) => h('button', { type: 'button', onclick: () => { err.textContent = ''; if (k === '⌫') pin = pin.slice(0, -1); else if (k === '✓') { submit(); return; } else if (pin.length < 12) pin += k; show(); } }, k);
    const overlay = h('div', { class: 'lock', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('lock.title') },
      h('img', { src: '/brand/SAEM_logo_reverse.svg', alt: 'SAEM' }), h('div', { class: 'product' }, t('lock.title')), dots, err,
      h('div', { class: 'pad' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map(key)));
    show();
    document.body.append(overlay);
  }
  setInterval(() => {
    if (locked || !data) return;
    const idle = Date.now() - last;
    if (data.lockMinutes > 0 && idle > data.lockMinutes * 60000) { lock(); return; }
    if (idle > 60000 && (cat !== (data.event && data.event.drinkIds.length ? '__event' : '') || query || dlg.open || window.scrollY > 0)) {
      dlg.open && dlg.close();
      cat = data.event && data.event.drinkIds.length ? '__event' : ''; query = ''; search.value = '';
      renderChips(); renderTiles(); window.scrollTo({ top: 0 });
    }
  }, 5000);
})();
