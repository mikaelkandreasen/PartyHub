'use strict';

const ASSET_V = (() => { try { return new URL(document.currentScript.src).searchParams.get('v') || ''; } catch { return ''; } })();

// Shared helpers for all pages: i18n (Danish or English), a small fetch wrapper, DOM helpers and the admin header.
(() => {
  const LANGS = ['en', 'da'];
  const qs = new URLSearchParams(location.search);
  let dict = {};
  let lang = 'da';

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  };

  async function initI18n() {
    // Priority: ?lang= in the URL, the user's saved choice, the server default (DEFAULT_LANG), then Danish.
    let l = qs.get('lang') || store.get('ph_lang') || document.documentElement.dataset.defaultLang || 'da';
    if (!LANGS.includes(l)) l = 'da';
    const res = await fetch(`/i18n/${l}.json?v=${ASSET_V}`);
    dict = await res.json();
    lang = l;
    document.documentElement.lang = l;
    applyI18n();
    return l;
  }

  function t(key, vars) {
    let s = dict[key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
    return s;
  }

  function applyI18n(root = document) {
    root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); el.title = t(el.dataset.i18nAria); });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    const titleKey = document.documentElement.dataset.title;
    if (titleKey) document.title = `${t(titleKey)} · ${t('app.name')}`;
  }

  class ApiError extends Error {
    constructor(status, code, detail) { super(code); this.status = status; this.code = code; this.detail = detail; }
  }

  async function api(path, { method = 'GET', body, raw, redirectOn401 = true } = {}) {
    const res = await fetch(path, {
      method,
      headers: raw ? { 'Content-Type': raw.type } : body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: raw || (body !== undefined ? JSON.stringify(body) : undefined),
      credentials: 'same-origin',
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401 && redirectOn401) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
      throw new ApiError(401, 'unauthorized');
    }
    if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'error', data && data.detail);
    return data;
  }

  function errorText(err) {
    const key = `error.${err && err.code}`;
    const msg = t(key);
    return msg === key ? t('common.error') : msg;
  }

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }

  // Danish decimals in the Danish UI: 1,3 / 1.3
  const fmtNum = (n) => String(n).replace('.', lang === 'da' ? ',' : '.');

  let toastTimer = null;
  function toast(text, isError = false) {
    let el = document.getElementById('toast');
    if (!el) { el = h('div', { id: 'toast', role: 'status' }); document.body.append(el); }
    el.className = `toast${isError ? ' bad' : ''} show`;
    el.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 5000 : 2500);
  }

  const fmtTime = (ts) => new Date(ts).toLocaleString(lang === 'da' ? 'da-DK' : 'en-GB');

  async function renderHeader() {
    const header = document.getElementById('top');
    if (!header) return;
    const sel = h('select', { 'aria-label': t('common.language'), onchange: (e) => { store.set('ph_lang', e.target.value); const u = new URL(location.href); u.searchParams.delete('lang'); location.href = u.toString(); } },
      LANGS.map((l) => h('option', { value: l, selected: l === lang }, l === 'da' ? 'Dansk' : 'English')));
    header.append(
      h('a', { class: 'brand', href: '/admin' }, h('img', { src: '/brand/SAEM_logo_reverse.svg', alt: 'SAEM' }), h('span', { class: 'product' }, t('app.name'))),
      h('nav', {}, h('a', { href: '/admin' }, t('nav.admin')), h('a', { href: '/bar' }, t('nav.bar')), h('a', { href: '/audit' }, t('nav.audit')), h('a', { href: '/about' }, t('nav.about'))),
      sel,
      h('button', { onclick: async () => { await api('/api/logout', { method: 'POST', redirectOn401: false }); location.href = '/login'; } }, t('nav.logout')),
    );
    try {
      const v = await (await fetch('/api/version')).json();
      const f = document.getElementById('ver');
      if (f) f.textContent = `PartyHub v${v.version}`;
    } catch { /* footer is optional */ }
  }

  // Schedule banner: what is on now (until when) and what starts next. `agenda` comes from /api/bar, /api/menu or /api/display.
  const hm = (ms) => new Date(ms).toLocaleTimeString(lang === 'da' ? 'da-DK' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  function agendaBanner(agenda) {
    if (!agenda || (!agenda.active.length && !agenda.upcoming.length)) return null;
    const on = agenda.active.map((a) => h('div', { class: `agbar ${a.kind}` }, h('strong', {}, `${a.kind === 'happy' ? '🍹' : '📣'} ${a.title}`), ' ', t('agenda.until', { time: hm(a.endsAt) }), a.note ? ` – ${a.note}` : ''));
    const next = agenda.upcoming.slice(0, 2).map((a) => h('div', { class: 'agbar next' }, `${t('agenda.next')}: ${a.title} ${t('agenda.at', { time: hm(a.startsAt) })}`));
    return h('div', { class: 'agenda' }, ...on, ...(on.length ? [] : next));
  }
  const happyIds = (agenda) => { const s = new Set(); let all = false; for (const a of (agenda ? agenda.active : [])) if (a.kind === 'happy') { if (a.drinkIds.length) a.drinkIds.forEach((i) => s.add(i)); else all = true; } return { all, ids: s, has: (id) => all || s.has(id), any: all || s.size > 0 }; };

  window.PH = { agendaBanner, happyIds, initI18n, t, applyI18n, api, errorText, h, fmtTime, fmtNum, toast, renderHeader, store, getLang: () => lang };
})();
