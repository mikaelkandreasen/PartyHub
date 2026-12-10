'use strict';

(async () => {
  const { t, api, h, errorText } = PH;
  await PH.initI18n();
  await PH.renderHeader();
  const main = document.getElementById('main');
  main.classList.add('wide');
  // Mandatory two-factor: an admin without it is sent here and can do nothing else until it is on.
  const need2fa = new URLSearchParams(location.search).has('setup2fa') || !!(await api('/api/me', { redirectOn401: false }).then((m) => m.twofaMissing).catch(() => false));
  const v = await fetch('/api/version').then((r) => r.json());
  const log = await fetch('/api/changelog', { credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : '')).catch(() => '');

  // ---- login history: when, from where, which method, how long the session was in use
  const lg = h('div', { class: 'card wide-card' });
  {
    const data = await api('/api/logins').catch(() => null);
    const lang = PH.getLang();
    const place = (l) => {
      let country = l.country || '';
      if (country === 'LAN') country = t('logins.lan');
      else if (/^[A-Z]{2}$/.test(country)) { try { country = new Intl.DisplayNames([lang], { type: 'region' }).of(country) || country; } catch { /* keep the code */ } }
      return [l.city, country].filter(Boolean).join(', ') || '–';
    };
    const device = (ua) => {
      const s = String(ua || '');
      const br = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : '';
      const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Mac OS X/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
      return [br, os].filter(Boolean).join(' / ') || '–';
    };
    const dur = (ms) => {
      const m = Math.max(0, Math.round(ms / 60000));
      if (m < 1) return '< 1 min';
      return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
    };
    const status = (l) => (l.current ? t('logins.active_now') : l.endedAt ? t(`logins.end_${l.endReason === 'bar' ? 'bar' : 'logout'}`) : (Date.now() - l.lastSeenAt < 5 * 60000 ? t('logins.active_now') : t('logins.end_timeout')));
    if (!data) lg.append(h('p', { class: 'error' }, t('common.error')));
    else if (!data.logins.length) lg.append(h('p', { class: 'muted' }, t('logins.empty')));
    else {
      lg.append(h('p', { class: 'muted' }, t('logins.intro')), h('div', { style: 'overflow-x:auto' }, h('table', {},
        h('thead', {}, h('tr', {}, ['logins.time', 'logins.location', 'logins.ip', 'logins.method', 'logins.device', 'logins.duration', 'logins.status'].map((k) => h('th', {}, t(k))))),
        h('tbody', {}, data.logins.map((l) => h('tr', {},
          h('td', {}, PH.fmtTime(l.startedAt)), h('td', {}, place(l)), h('td', {}, h('code', {}, l.ip || '–')),
          h('td', {}, t(`logins.m_${l.method.replace('+', '_')}`)), h('td', {}, device(l.userAgent)),
          h('td', {}, dur((l.endedAt || l.lastSeenAt) - l.startedAt)), h('td', {}, status(l))))))));
    }
  }

  // ---- two-factor login (authenticator app)
  const tf = h('div', { class: 'card' });
  async function renderTwofa() {
    const st = await api('/api/2fa').catch(() => null);
    if (!st) { tf.replaceChildren(); return; }
    const msg = h('p', { class: 'msg', role: 'status' });
    if (st.enabled) {
      const pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': t('login.password') });
      const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 12, 'aria-label': t('login.code') });
      tf.replaceChildren(
        h('p', { class: 'ok' }, '✓ ' + t('twofa.on', { n: st.recoveryLeft })),
        h('p', { class: 'muted' }, t('twofa.disable_hint')),
        h('label', {}, t('login.password')), pw, h('label', {}, t('login.code')), code,
        h('p', {}, h('button', { type: 'button', class: 'danger', onclick: async () => {
          try { await api('/api/2fa/disable', { method: 'POST', body: { password: pw.value, code: code.value } }); await renderTwofa(); } catch (ex) { msg.className = 'msg error'; msg.textContent = ex.code === 'wrong_code' ? t('twofa.wrong') : errorText(ex); }
        } }, t('twofa.disable'))), msg);
      return;
    }
    tf.replaceChildren(
      h('p', { class: 'error' }, '✗ ' + t('twofa.off')),
      h('p', { class: 'muted' }, t('twofa.intro')),
      h('p', {}, h('button', { type: 'button', class: 'primary', onclick: async () => {
        try {
          const s = await api('/api/2fa/setup', { method: 'POST', body: {} });
          const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 7, 'aria-label': t('login.code') });
          tf.replaceChildren(
            h('p', {}, t('twofa.scan')),
            h('img', { src: QR.svgUri(s.otpauth), alt: '', style: 'width:200px;height:200px;background:#fff;padding:6px;border:1px solid var(--line)' }),
            h('p', { class: 'muted' }, t('twofa.manual')), h('p', {}, h('code', {}, s.secret.match(/.{1,4}/g).join(' '))),
            h('label', {}, t('twofa.confirm')), code,
            h('p', {}, h('button', { type: 'button', class: 'primary', onclick: async () => {
              try {
                const r = await api('/api/2fa/enable', { method: 'POST', body: { code: code.value } });
                tf.replaceChildren(h('p', { class: 'ok' }, '✓ ' + t('twofa.enabled')), h('p', {}, t('twofa.recovery')),
                  h('pre', {}, r.recoveryCodes.join('\n')), h('p', { class: 'muted' }, t('twofa.recovery_hint')));
              } catch (ex) { msg.className = 'msg error'; msg.textContent = ex.code === 'wrong_code' ? t('twofa.wrong') : errorText(ex); }
            } }, t('twofa.enable'))), msg);
        } catch (ex) { msg.className = 'msg error'; msg.textContent = errorText(ex); }
      } }, t('twofa.start'))), msg);
  }
  await renderTwofa();

  // A short overview first; everything else sits behind headings in a collapsible side menu.
  const sections = [
    ['overview', t('about.overview'), [
      h('p', {}, t('about.description')),
      h('div', { class: 'card' },
        h('p', {}, h('strong', {}, `${t('about.latest')}: `), `v${v.version}`),
        h('p', {}, h('strong', {}, `${t('about.build')}: `), v.build)),
      h('p', { class: 'muted' }, h('a', { href: '#changelog' }, t('about.changelog')))]],
    ['logins', t('logins.title'), [lg]],
    ['twofa', t('twofa.title'), [tf]],
    ['changelog', t('about.changelog'), [h('pre', {}, log)]],
  ];
  const content = h('div', { class: 'aboutcontent' });
  const side = h('nav', { class: 'sidenav', 'aria-label': t('about.sections') }, sections.map(([id, title]) => h('a', { href: `#${id}`, 'data-id': id }, title)));
  const wrap = h('div', { class: 'aboutwrap' }, side, content);
  const setCollapsed = (c) => { wrap.classList.toggle('collapsed', c); toggle.setAttribute('aria-expanded', String(!c)); PH.store.set('ph_about_menu', c ? '0' : '1'); };
  const toggle = h('button', { type: 'button', class: 'sidetoggle', onclick: () => setCollapsed(!wrap.classList.contains('collapsed')) }, '☰ ' + t('about.sections'));
  function show() {
    const cur = sections.find(([id]) => id === location.hash.slice(1)) || (need2fa ? sections.find(([id]) => id === 'twofa') : null) || sections[0];
    content.classList.toggle('widecontent', cur[0] === 'logins');
    content.replaceChildren(h('h2', {}, cur[1]), ...cur[2]);
    for (const el of side.children) el.classList.toggle('active', el.dataset.id === cur[0]);
  }
  window.addEventListener('hashchange', show);
  main.replaceChildren(h('h1', {}, t('about.title')), need2fa ? h('p', { class: 'error', role: 'alert' }, t('twofa.required')) : '', toggle, wrap);
  setCollapsed(PH.store.get('ph_about_menu') === '0');
  show();
})();
