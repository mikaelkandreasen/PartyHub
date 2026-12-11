'use strict';

// Backup tab: download or restore all drinks, links, events, kegs and scenes as one file, and the automatic database copies.
ADMIN.register('backup', 'tab.backup', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { msg.className = `msg ${cls}`; msg.textContent = text; };
  const list = h('div', {});
  const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!confirm(t('backup.import_confirm'))) return;
    try {
      const data = JSON.parse(await f.text());
      const r = await api('/api/import', { method: 'POST', body: data });
      say('ok', t('backup.imported', { drinks: r.drinks, events: r.events }));
    } catch (ex) { say('error', ex instanceof SyntaxError ? t('error.invalid_import') : (t(`error.${ex.code}`) !== `error.${ex.code}` ? t(`error.${ex.code}`) : errorText(ex))); }
  } });

  async function loadBackups() {
    const { backups, keep, push } = await api('/api/backups');
    const daily = backups.filter((b) => !b.safety)[0];
    const restore = async (b) => {
      if (!confirm(t('backup.restore_confirm', { name: b.name }))) return;
      try {
        const r = await api(`/api/backups/${encodeURIComponent(b.name)}/restore`, { method: 'POST', body: { confirm: true } });
        say('ok', t('backup.restored', { name: b.name, safety: r.safetyCopy }));
        setTimeout(() => location.reload(), 2500);
      } catch (ex) { say('error', t(`error.${ex.code}`) !== `error.${ex.code}` ? t(`error.${ex.code}`) : errorText(ex)); }
    };
    const pushLine = push && push.configured ? h('p', { class: push.last && !push.last.ok ? 'error' : 'muted' }, push.last ? (push.last.ok ? `☁ ${t('backup.push_ok', { time: PH.fmtTime(push.last.at) })}` : `☁ ${t('backup.push_failed', { err: push.last.error || '' })}`) : `☁ ${t('backup.push_none')}`, ' ', h('button', { type: 'button', onclick: async () => { try { await api('/api/backups/push', { method: 'POST', body: {} }); say('ok', t('backup.push_sent')); } catch (ex) { say('error', t('error.push_failed')); } await loadBackups(); } }, t('backup.push_now'))) : h('p', { class: 'muted' }, t('backup.push_off'));
    list.replaceChildren(h('p', { class: 'muted' }, t('backup.auto', { n: keep })), pushLine, daily ? h('p', { class: 'muted' }, t('backup.last', { time: PH.fmtTime(daily.at) })) : '',
      backups.length ? h('div', { style: 'overflow-x:auto' }, h('table', {}, h('tbody', {}, backups.map((b) => h('tr', {},
        h('td', {}, h('code', {}, b.name), b.safety ? h('span', { class: 'safety-tag' }, t('backup.safety')) : ''),
        h('td', {}, `${Math.max(1, Math.round(b.size / 1024))} KB`), h('td', {}, PH.fmtTime(b.at)),
        h('td', { class: 'actions' }, h('a', { class: 'btn', href: `/api/backups/${encodeURIComponent(b.name)}`, download: b.name }, t('backup.download')), h('button', { type: 'button', class: 'danger', onclick: () => restore(b) }, t('backup.restore')))))))) : h('p', { class: 'muted' }, t('backup.none')));
  }

  box.replaceChildren(h('h2', {}, t('backup.title')),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('backup.intro')),
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: '/api/export', download: '' }, t('backup.export')),
        h('button', { type: 'button', onclick: () => file.click() }, t('backup.import')), file), msg),
    h('h2', {}, t('backup.db_title')),
    h('div', { class: 'card' }, list, h('button', { type: 'button', class: 'primary', onclick: async () => { try { await api('/api/backups', { method: 'POST', body: {} }); await loadBackups(); say('ok', t('backup.made')); } catch (ex) { say('error', errorText(ex)); } } }, t('backup.now'))));
  await loadBackups();
});
