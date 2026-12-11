'use strict';

// Display page for a TV or a second screen. Opened with /display?k=<secret>; refreshes itself every 5 seconds.
(async () => {
  const { t, h } = PH;
  await PH.initI18n();
  const k = new URLSearchParams(location.search).get('k') || '';
  const prof = new URLSearchParams(location.search).get('p') || '';
  const head = document.getElementById('dhead');
  const main = document.getElementById('dmain');
  const ready = document.getElementById('dready');
  const agendaEl = h('div', { class: 'dagenda', hidden: true });
  head.after(agendaEl);
  const keepAwake = async () => { try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch { /* not allowed */ } };
  keepAwake();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

  // ---- full screen: button (shown while the mouse or a finger moves), F key, double click
  const fsEl = document.documentElement;
  const fsOn = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const fsToggle = async () => {
    try {
      if (fsOn()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else await (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen).call(fsEl);
    } catch { /* refused by the browser */ }
  };
  if (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen) {
    const fsBtn = h('button', { type: 'button', class: 'fsbtn', 'aria-label': t('display.fullscreen'), title: `${t('display.fullscreen')} (F)`, onclick: fsToggle }, '⛶');
    document.body.append(fsBtn);
    let idle = null;
    const wake = () => { document.body.classList.add('awake'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.remove('awake'), 3000); };
    for (const ev of ['mousemove', 'touchstart', 'keydown']) document.addEventListener(ev, wake, { passive: true });
    document.addEventListener('keydown', (e) => { if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) fsToggle(); });
    document.addEventListener('dblclick', fsToggle);
    wake();
  }

  // ---- photo slideshow: two layers that cross-fade
  const slide = { ids: [], i: 0, front: h('img', { alt: '', class: 'on' }), back: h('img', { alt: '' }), timer: null, box: null };
  function showNext() {
    if (!slide.ids.length) return;
    slide.i = (slide.i + 1) % slide.ids.length;
    const src = `/api/display/photo/${encodeURIComponent(slide.ids[slide.i])}?k=${encodeURIComponent(k)}`;
    const img = new Image();
    img.onload = () => { slide.back.src = src; slide.back.classList.add('on'); slide.front.classList.remove('on'); [slide.front, slide.back] = [slide.back, slide.front]; };
    img.src = src;
  }
  function setPhotos(ids) {
    const same = ids.length === slide.ids.length && ids.every((x, n) => x === slide.ids[n]);
    if (same) return;
    slide.ids = ids; slide.i = -1;
    clearInterval(slide.timer);
    if (ids.length) { showNext(); slide.timer = setInterval(showNext, 7000); }
  }

  const card = (cls, title, ...body) => h('section', { class: `dcard ${cls}` }, h('h2', {}, title), ...body.flat());
  const emptyP = (key) => h('p', { class: 'dempty' }, t(key));

  function topCard(d) {
    const max = Math.max(1, ...d.top.items.map((i) => i.count));
    return card('top', t(d.top.scope === 'event' ? 'display.top_event' : 'display.top_recent'),
      d.top.items.length ? h('ol', {}, d.top.items.map((i) => h('li', {},
        h('span', { class: 'nm' }, `${i.emoji} ${i.name}`), h('span', { class: 'cnt' }, String(i.count)),
        h('i', { style: `width:${Math.max(4, Math.round((i.count / max) * 100))}%` })))) : emptyP('display.top_empty'),
      d.top.total ? h('p', { class: 'dsmall' }, t('display.top_total', { n: d.top.total })) : '');
  }
  function karaokeCard(d) {
    const kk = d.karaoke;
    if (!kk.configured) return card('kar', t('display.karaoke'), emptyP('display.not_configured'));
    const line = (x) => h('li', {}, h('span', { class: 'who' }, x.singer), h('span', { class: 'what' }, x.artist ? `${x.title} – ${x.artist}` : x.title));
    return card('kar', `🎤 ${t('display.karaoke')}`,
      kk.connected ? '' : h('p', { class: 'dwarn' }, t('display.ke_down')),
      kk.now ? h('div', { class: 'now' }, h('span', { class: 'lbl' }, t('display.now_singing')), h('strong', {}, kk.now.singer), h('span', {}, kk.now.artist ? `${kk.now.title} – ${kk.now.artist}` : kk.now.title)) : '',
      kk.items.length ? [h('h3', {}, t('display.next_up')), h('ol', { class: 'queue' }, kk.items.slice(0, 8).map(line)), kk.total > 8 ? h('p', { class: 'dsmall' }, t('display.and_more', { n: kk.total - 8 })) : ''] : (kk.now ? '' : emptyP('display.karaoke_empty')));
  }
  function musicCard(d) {
    const m = d.music;
    if (!m.configured) return card('mus', t('display.music'), emptyP('display.not_configured'));
    if (!m.reachable) return card('mus', `🎵 ${t('display.music')}`, h('p', { class: 'dwarn' }, t('display.sonos_down')));
    const next = m.queue.slice(1, 6);
    return card('mus', `🎵 ${t('display.music')}`,
      m.title ? h('div', { class: 'now' }, h('span', { class: 'lbl' }, t(m.state === 'PLAYING' ? 'display.playing' : 'display.paused')), h('strong', {}, m.title), h('span', {}, m.artist)) : emptyP('display.music_empty'),
      next.length ? [h('h3', {}, t('display.next_up')), h('ol', { class: 'queue' }, next.map((x) => h('li', {}, h('span', { class: 'what' }, x.artist ? `${x.title} – ${x.artist}` : x.title))))] : '');
  }
  function photoCard(d) {
    if (!d.photos.configured) return card('pho', t('display.photos'), emptyP('display.not_configured'));
    if (!slide.box) slide.box = h('div', { class: 'frame' }, slide.front, slide.back);
    return h('section', { class: 'dcard pho' }, d.photos.items.length ? slide.box : h('div', { class: 'frame' }, h('p', { class: 'dempty' }, t(d.photos.ok ? 'display.photos_empty' : 'display.photos_down'))));
  }
  function qrCard(d) {
    return h('section', { class: 'dcard qrc' }, h('img', { src: QR.svgUri(d.menuUrl), alt: '' }), h('p', {}, t('display.scan')));
  }

  let lastErr = 0;
  async function tick() {
    let d;
    try {
      const r = await fetch(`/api/display${k ? `?k=${encodeURIComponent(k)}${prof ? `&p=${encodeURIComponent(prof)}` : ''}` : ''}`, { cache: 'no-store' });
      if (r.status === 401) { main.replaceChildren(h('p', { class: 'dwarn big' }, t('display.bad_link'))); return; }
      if (!r.ok) throw new Error('feed');
      d = await r.json();
      lastErr = 0;
    } catch {
      lastErr += 1;
      if (lastErr >= 2) head.querySelector('.off')?.classList.add('on');
      return;
    }
    head.querySelector('.off')?.classList.remove('on');
    head.replaceChildren(h('img', { src: '/brand/SAEM_logo_reverse.svg', alt: 'SAEM', class: 'logo' }), h('div', { class: 'ttl' }, d.event ? d.event.name : t('display.title')),
      h('div', { class: 'clock' }, new Date(d.now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), h('span', { class: 'off' }, t('display.offline')));
    const ag = PH.agendaBanner(d.agenda);
    agendaEl.hidden = !ag; agendaEl.replaceChildren(...(ag ? [ag] : []));
    const cols = [];
    if (d.widgets.top && d.top) cols.push(topCard(d));
    const mid = [];
    if (d.widgets.photos && d.photos) mid.push(photoCard(d));
    else if (d.widgets.qr && d.menuUrl) mid.push(qrCard(d));
    if (mid.length) cols.push(h('div', { class: 'col mid' }, mid));
    const right = [];
    if (d.widgets.karaoke && d.karaoke) right.push(karaokeCard(d));
    if (d.widgets.music && d.music) right.push(musicCard(d));
    if (d.widgets.requests && d.requests && d.requests.length) right.push(card('req', `🎧 ${t('display.requests')}`, h('ul', { class: 'q' }, d.requests.map((r) => h('li', {}, h('span', { class: 'who' }, r.name), h('span', { class: 'what' }, r.text))))));
    if (d.widgets.photos && d.photos && d.widgets.qr && d.menuUrl) right.push(qrCard(d));
    if (right.length) cols.push(h('div', { class: 'col' }, right));
    main.className = `cols${cols.length}`;
    main.replaceChildren(...cols);
    if (d.widgets.photos && d.photos) setPhotos(d.photos.items.map((p) => p.id));
    if (d.ready && d.ready.length) {
      ready.hidden = false;
      ready.replaceChildren(h('span', { class: 'lbl' }, t('display.ready')), ...d.ready.map((o) => h('span', { class: 'chip' }, o.table ? `${o.name} · ${o.table}` : o.name)));
    } else ready.hidden = true;
  }
  await tick();
  setInterval(tick, 10000);
  try { let t0 = 0; const es = new EventSource(`/api/display/stream?k=${encodeURIComponent(k)}`); es.addEventListener('change', () => { if (Date.now() - t0 > 800) { t0 = Date.now(); tick(); } }); } catch { /* polling only */ }
})();
