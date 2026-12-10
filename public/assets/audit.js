'use strict';

(async () => {
  const { t, api, h, errorText, fmtTime } = PH;
  await PH.initI18n();
  await PH.renderHeader();
  const main = document.getElementById('main');
  main.classList.add('wide');
  const tbody = h('tbody', {});
  const more = h('button', { onclick: () => load() }, t('audit.more'));
  const empty = h('p', { class: 'muted', hidden: true }, t('audit.empty'));
  let oldest = null;
  main.replaceChildren(
    h('h1', {}, t('audit.title')),
    h('div', { class: 'card' }, h('table', {},
      h('thead', {}, h('tr', {}, ['audit.time', 'audit.actor', 'audit.action', 'audit.detail', 'audit.ip'].map((k) => h('th', {}, t(k))))),
      tbody)),
    empty, more,
  );

  async function load() {
    try {
      const { entries } = await api(`/api/audit?limit=100${oldest ? `&before=${oldest}` : ''}`);
      for (const e of entries) {
        tbody.append(h('tr', {},
          h('td', {}, fmtTime(e.ts)), h('td', {}, e.actor), h('td', {}, h('code', {}, e.action)),
          h('td', {}, e.detail ? h('code', {}, JSON.stringify(e.detail)) : ''), h('td', {}, e.ip || '')));
        oldest = e.id;
      }
      more.hidden = entries.length < 100;
      empty.hidden = tbody.children.length > 0;
    } catch (ex) { main.append(h('p', { class: 'error' }, errorText(ex))); }
  }
  load();
})();
