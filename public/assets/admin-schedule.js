'use strict';

// Schedule tab ("Tidsplan"): happy hours and announcements that start and stop by themselves.
ADMIN.register('schedule', 'tab.schedule', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { msg.className = `msg ${cls}`; msg.textContent = text; };
  const codeText = (ex) => (ex.code && t(`error.${ex.code}`) !== `error.${ex.code}` ? t(`error.${ex.code}`) : errorText(ex));
  const drinks = (await api('/api/drinks')).drinks;
  const DAYS = [[1, 'mon'], [2, 'tue'], [3, 'wed'], [4, 'thu'], [5, 'fri'], [6, 'sat'], [0, 'sun']];   // Monday first; the number is JS getDay()
  const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const status = h('div', {});
  const list = h('div', {});

  function card(e) {
    const isHappy = e.kind === 'happy';
    const title = h('input', { value: e.title, maxlength: 40 });
    const note = h('input', { value: e.note, maxlength: 120, placeholder: t(isHappy ? 'sched.note_ph_happy' : 'sched.note_ph_info') });
    const start = h('input', { type: 'time', value: e.start, required: true });
    const end = h('input', { type: 'time', value: e.end, required: true });
    const from = h('input', { type: 'date', value: e.dateFrom });
    const to = h('input', { type: 'date', value: e.dateTo });
    const active = h('input', { type: 'checkbox', checked: e.active });
    const dayBtns = DAYS.map(([n, key]) => h('button', { type: 'button', class: `daybtn${e.days.includes(n) ? ' on' : ''}`, 'aria-pressed': String(e.days.includes(n)), 'data-d': n,
      onclick: (ev) => { const on = ev.currentTarget.classList.toggle('on'); ev.currentTarget.setAttribute('aria-pressed', String(on)); } }, t(`sched.d_${key}`)));
    const picks = new Set(e.drinkIds);
    const allBox = h('input', { type: 'checkbox', checked: !picks.size });
    const checks = drinks.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-id': d.id, checked: picks.has(d.id), onchange: () => { allBox.checked = !checks.some((c) => c.querySelector('input').checked); } }), h('span', {}, `${d.emoji} ${d.name}`)));
    allBox.onchange = () => { if (allBox.checked) checks.forEach((c) => { c.querySelector('input').checked = false; }); else allBox.checked = !checks.some((c) => c.querySelector('input').checked); };
    const body = () => ({
      kind: e.kind, title: title.value, note: note.value, start: start.value, end: end.value, dateFrom: from.value, dateTo: to.value, active: active.checked,
      days: dayBtns.filter((b) => b.classList.contains('on')).map((b) => Number(b.dataset.d)),
      drinkIds: isHappy ? checks.map((c) => c.querySelector('input')).filter((i) => i.checked).map((i) => i.dataset.id) : [],
    });
    const save = async () => {
      try { await api(e.id ? `/api/schedule/${e.id}` : '/api/schedule', { method: e.id ? 'PUT' : 'POST', body: body() }); say('ok', t('sched.saved')); await load(); } catch (ex) { say('error', codeText(ex)); }
    };
    return h('div', { class: `card sched ${e.kind}` },
      h('div', { class: 'row' }, h('span', { class: 'badge' }, t(isHappy ? 'sched.kind_happy' : 'sched.kind_info')), h('label', { class: 'check' }, active, h('span', {}, t('sched.active')))),
      h('div', { class: 'cfggrid' }, h('div', {}, h('label', {}, t('sched.title')), title), h('div', {}, h('label', {}, t('sched.note')), note)),
      h('label', {}, t('sched.days')), h('div', { class: 'daybtns' }, dayBtns), h('p', { class: 'muted' }, t('sched.days_hint')),
      h('div', { class: 'cfggrid' }, h('div', {}, h('label', {}, t('sched.start')), start), h('div', {}, h('label', {}, t('sched.end')), end)),
      h('p', { class: 'muted' }, t('sched.time_hint')),
      h('div', { class: 'cfggrid' }, h('div', {}, h('label', {}, t('sched.from')), from), h('div', {}, h('label', {}, t('sched.to')), to)),
      isHappy ? [h('label', {}, t('sched.drinks')), h('label', { class: 'check' }, allBox, h('span', {}, t('sched.all_drinks'))), h('div', { class: 'checklist' }, checks)] : '',
      h('div', { class: 'row', style: 'margin-top:.75rem' },
        h('button', { type: 'button', class: 'primary', onclick: save }, t('common.save')),
        h('button', { type: 'button', class: 'danger', onclick: async () => {
          if (!e.id) { await load(); return; }
          if (!confirm(t('sched.delete_confirm', { name: e.title }))) return;
          try { await api(`/api/schedule/${e.id}`, { method: 'DELETE' }); await load(); } catch (ex) { say('error', codeText(ex)); }
        } }, t('common.delete'))));
  }

  async function load() {
    const d = await api('/api/schedule');
    const a = d.agenda;
    status.replaceChildren(
      a.active.length ? h('p', { class: 'ok' }, a.active.map((x) => `✓ ${t('sched.now_on', { title: x.title, time: hhmm(x.endsAt) })}`).join(' · '))
        : h('p', { class: 'muted' }, t('sched.nothing_now')),
      a.upcoming.length ? h('p', { class: 'muted' }, `${t('sched.next')}: ${a.upcoming.slice(0, 3).map((x) => `${x.title} ${hhmm(x.startsAt)}`).join(' · ')}`) : '');
    list.replaceChildren(...(d.entries.length ? d.entries.map(card) : [h('p', { class: 'muted' }, t('sched.empty'))]));
  }
  const addNew = (kind) => {
    const c = card({ kind, title: t(kind === 'happy' ? 'sched.default_happy' : 'sched.default_info'), note: '', days: kind === 'happy' ? [5, 6] : [], start: kind === 'happy' ? '17:00' : '20:00', end: kind === 'happy' ? '19:00' : '20:30', dateFrom: '', dateTo: '', drinkIds: [], active: true });
    list.prepend(c); c.scrollIntoView({ block: 'nearest' });
  };

  box.replaceChildren(h('h2', {}, t('sched.title_h')), h('p', { class: 'muted' }, t('sched.intro')), status,
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => addNew('happy') }, `🍹 ${t('sched.add_happy')}`), h('button', { type: 'button', onclick: () => addNew('info') }, `📣 ${t('sched.add_info')}`)),
    msg, list);
  await load();
});
