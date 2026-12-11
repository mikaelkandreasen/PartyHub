'use strict';

// Monitoring tab: open alarms, what is watched, where alarms are pushed (a webhook such as ntfy.sh), and the history.
ADMIN.register('monitor', 'tab.monitor', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { msg.className = `msg ${cls}`; msg.textContent = text; };
  const codeText = (ex) => (ex.code && t(`error.${ex.code}`) !== `error.${ex.code}` ? t(`error.${ex.code}`) : errorText(ex));
  const live = h('div', {});
  const hist = h('div', {});
  const form = h('div', { class: 'card' });
  const ago = (ts) => PH.fmtTime(ts);

  async function load() {
    const d = await api('/api/monitor');
    live.replaceChildren(d.alerts.length ? d.alerts.map((a) => h('div', { class: `alertbox ${a.severity}` }, h('strong', {}, a.message), h('span', { class: 'when' }, `${t('monitor.since')} ${ago(a.firstAt)}`)))
      : h('p', { class: 'ok' }, `✓ ${t('monitor.all_ok')}`),
    h('p', { class: 'muted' }, d.checkedAt ? t('monitor.checked', { time: ago(d.checkedAt) }) : t('monitor.not_yet')));
    hist.replaceChildren(d.history.length ? h('table', {}, h('tbody', {}, d.history.map((a) => h('tr', {}, h('td', {}, a.message), h('td', { class: 'muted' }, ago(a.firstAt)), h('td', { class: 'muted' }, `→ ${ago(a.resolvedAt)}`))))) : h('p', { class: 'muted' }, t('monitor.no_history')));
    const s = d.settings;
    const hook = h('input', { type: 'url', maxlength: 300, value: s.webhookUrl, placeholder: 'https://ntfy.sh/mit-partyhub', 'aria-label': t('monitor.webhook') });
    const evBoxes = s.eventKeys.map((k) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-k': k, checked: s.events.includes(k) }), h('span', {}, t(`monitor.ev_${k}`))));
    const level = h('select', { 'aria-label': t('monitor.notify') }, ['warning', 'critical', 'off'].map((v) => h('option', { value: v, selected: s.notify === v }, t(`monitor.notify_${v}`))));
    const net = h('input', { type: 'url', maxlength: 300, value: s.internetUrl, placeholder: 'https://www.cloudflare.com/cdn-cgi/trace', 'aria-label': t('monitor.internet') });
    const skip = d.links.map((l) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: l, checked: !s.skip.includes(l) }), h('span', {}, l)));
    form.replaceChildren(h('h3', {}, t('monitor.settings')), h('p', { class: 'muted' }, t('monitor.watched')),
      skip.length ? [h('label', {}, t('monitor.links')), ...skip] : '',
      h('label', {}, t('monitor.internet')), net, h('p', { class: 'muted' }, t('monitor.internet_hint')),
      h('label', {}, t('monitor.webhook')), hook, h('p', { class: 'muted' }, t('monitor.webhook_hint')),
      h('label', {}, t('monitor.notify')), level,
      h('label', {}, t('monitor.events')), h('p', { class: 'muted' }, t('monitor.events_hint')),
      ...evBoxes,
      h('div', { class: 'row', style: 'margin-top:.75rem' },
        h('button', { type: 'button', class: 'primary', onclick: async () => {
          try {
            await api('/api/monitor', { method: 'PUT', body: { webhookUrl: hook.value.trim(), notify: level.value, events: evBoxes.map((l) => l.querySelector('input')).filter((i) => i.checked).map((i) => i.dataset.k), internetUrl: net.value.trim(), skip: skip.filter((l) => !l.querySelector('input').checked).map((l) => l.querySelector('input').value) } });
            say('ok', t('monitor.saved')); await load();
          } catch (ex) { say('error', codeText(ex)); }
        } }, t('common.save')),
        h('button', { type: 'button', onclick: async () => { try { await api('/api/monitor/test', { method: 'POST', body: {} }); say('ok', t('monitor.test_sent')); } catch (ex) { say('error', codeText(ex)); } } }, t('monitor.test'))));
  }

  box.replaceChildren(h('div', { class: 'row between' }, h('h2', {}, t('monitor.title')),
    h('button', { type: 'button', onclick: async () => { try { await api('/api/monitor/check', { method: 'POST', body: {} }); await load(); say('ok', t('monitor.checked_now')); } catch (ex) { say('error', codeText(ex)); } } }, t('monitor.check_now'))),
  h('p', { class: 'muted' }, t('monitor.intro')), msg, h('div', { class: 'card' }, live), form, h('h2', {}, t('monitor.history')), h('div', { class: 'card' }, hist));
  await load();
});
