'use strict';

// Security tab: who is signed in (and sign them out), sign all bartenders out, lift a PIN lock-out.
ADMIN.register('security', 'tab.security', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { msg.className = `msg ${cls}`; msg.textContent = text; };
  const list = h('div', {});
  const device = (ua) => { const u = String(ua || ''); const os = /iPhone|iPad/.test(u) ? 'iOS' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac OS/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : ''; const br = /Edg\//.test(u) ? 'Edge' : /Chrome\//.test(u) ? 'Chrome' : /Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : ''; return [br, os].filter(Boolean).join(' · ') || '–'; };
  const act = async (fn, okText) => { try { const r = await fn(); say('ok', okText); await load(); return r; } catch (ex) { say('error', errorText(ex)); return null; } };

  async function load() {
    const d = await api('/api/sessions');
    const weak = (await api('/api/bartenders')).bartenders.filter((b) => b.weakPin);
    list.replaceChildren(
      h('p', { class: 'muted' }, t('security.sessions_hint', { n: d.idleMinutes })),
      h('div', { style: 'overflow-x:auto' }, h('table', {}, h('tbody', {}, d.sessions.map((s) => h('tr', {},
        h('td', {}, PH.fmtTime(s.startedAt)), h('td', {}, [s.city, s.country === 'LAN' ? t('logins.lan') : s.country].filter(Boolean).join(', ') || s.ip), h('td', {}, device(s.userAgent)),
        h('td', {}, s.current ? h('strong', {}, t('security.this_device')) : h('button', { type: 'button', class: 'danger', onclick: () => act(() => api(`/api/sessions/${s.id}/revoke`, { method: 'POST', body: {} }), t('security.revoked')) }, t('security.sign_out')))))))),
      h('div', { class: 'row', style: 'margin-top:.75rem' }, h('button', { type: 'button', onclick: () => act(() => api('/api/sessions/revoke-others', { method: 'POST', body: {} }), t('security.revoked')) }, t('security.sign_out_others'))),
      weak.length ? h('p', { class: 'error' }, `⚠ ${t('security.weak_pins', { names: weak.map((b) => b.name).join(', ') })}`) : '');
  }
  box.replaceChildren(h('h2', {}, t('security.title')), h('p', { class: 'muted' }, t('security.intro')), msg,
    h('div', { class: 'card' }, h('h3', {}, t('security.sessions')), list),
    h('div', { class: 'card' }, h('h3', {}, t('security.bar')), h('p', { class: 'muted' }, t('security.bar_hint')),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'danger', onclick: () => { if (confirm(t('security.bar_confirm'))) act(() => api('/api/bar-sessions/revoke', { method: 'POST', body: {} }), t('security.bar_done')); } }, t('security.bar_signout')),
        h('button', { type: 'button', onclick: () => act(() => api('/api/security/unlock', { method: 'POST', body: {} }), t('security.unlocked')) }, t('security.unlock')))));
  await load();
});
