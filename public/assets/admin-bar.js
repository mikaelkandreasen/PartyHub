'use strict';

// Bar tab: bartender PIN, lock time and the kegs (draught beer).
ADMIN.register('bar', 'tab.bar', async (box) => {
  const { t, api, h, errorText } = PH;
  let st = await api('/api/settings');

  // ---- PIN and lock
  const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 12, autocomplete: 'new-password', 'aria-label': t('barcfg.pin') });
  const lock = h('input', { type: 'number', min: 0, max: 240, value: st.lockMinutes, 'aria-label': t('barcfg.lock') });
  const pmsg = h('p', { class: 'msg', role: 'status' });
  const pinState = h('p', {});
  const showPin = () => { pinState.className = st.pinSet ? 'ok' : 'muted'; pinState.textContent = st.pinSet ? '✓ ' + t('barcfg.pin_on') : t('barcfg.pin_off'); };
  showPin();
  const say = (cls, text) => { pmsg.className = `msg ${cls}`; pmsg.textContent = text; };
  const pinCard = h('div', { class: 'card' }, h('p', { class: 'muted' }, t('barcfg.intro')), pinState,
    h('label', {}, t('barcfg.pin')), pin,
    h('div', { class: 'row', style: 'margin-top:.75rem' },
      h('button', { class: 'primary', type: 'button', onclick: async () => {
        try { st = await api('/api/settings/pin', { method: 'PUT', body: { pin: pin.value } }); pin.value = ''; showPin(); say('ok', t('barcfg.pin_saved')); } catch (ex) { say('error', ex.code === 'invalid_pin' ? t('error.invalid_pin') : errorText(ex)); }
      } }, t('barcfg.pin_save')),
      h('button', { class: 'danger', type: 'button', onclick: async () => {
        try { st = await api('/api/settings/pin', { method: 'PUT', body: { pin: '' } }); showPin(); say('ok', t('barcfg.pin_removed')); } catch (ex) { say('error', errorText(ex)); }
      } }, t('barcfg.pin_remove'))),
    h('label', {}, t('barcfg.lock')), lock, h('p', { class: 'muted' }, t('barcfg.lock_hint')),
    h('button', { class: 'primary', type: 'button', onclick: async () => {
      try { st = await ADMIN.saveSettings({ lockMinutes: Number(lock.value) }); say('ok', t('barcfg.saved')); } catch (ex) { say('error', errorText(ex)); }
    } }, t('common.save')), pmsg);

  // ---- kegs
  const kmsg = h('p', { class: 'msg', role: 'status' });
  const kbox = h('div', {});
  function kegRow(k = { name: '', volumeL: 30, glassCl: 40, active: true }) {
    const row = h('div', { class: 'kegrow', 'data-id': k.id || '' },
      h('input', { class: 'name', value: k.name, maxlength: 40, placeholder: t('keg.name'), 'aria-label': t('keg.name') }),
      h('input', { class: 'vol', type: 'number', min: 1, max: 200, step: 'any', value: k.volumeL, 'aria-label': t('keg.volume') }),
      h('input', { class: 'glass', type: 'number', min: 5, max: 100, step: 'any', value: k.glassCl, 'aria-label': t('keg.glass') }),
      h('label', { class: 'check' }, h('input', { class: 'act', type: 'checkbox', checked: k.active }), h('span', {}, t('keg.active'))),
      h('button', { type: 'button', class: 'danger', onclick: async () => {
        if (k.id) { if (!confirm(t('keg.delete_confirm', { name: k.name }))) return; try { await api(`/api/kegs/${k.id}`, { method: 'DELETE' }); } catch (ex) { kmsg.className = 'msg error'; kmsg.textContent = errorText(ex); return; } }
        row.remove();
      } }, t('common.delete')));
    return row;
  }
  async function loadKegs() { kbox.replaceChildren(...(await api('/api/kegs')).kegs.map(kegRow)); }
  async function saveKegs() {
    try {
      for (const r of kbox.children) {
        const body = { name: r.querySelector('.name').value, volumeL: Number(r.querySelector('.vol').value), glassCl: Number(r.querySelector('.glass').value), active: r.querySelector('.act').checked };
        if (r.dataset.id) await api(`/api/kegs/${r.dataset.id}`, { method: 'PUT', body }); else await api('/api/kegs', { method: 'POST', body });
      }
      kmsg.className = 'msg ok'; kmsg.textContent = t('keg.saved');
      await loadKegs();
    } catch (ex) { kmsg.className = 'msg error'; kmsg.textContent = errorText(ex); }
  }

  box.replaceChildren(h('h2', {}, t('barcfg.title')), pinCard,
    h('h2', {}, t('keg.title')),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('keg.intro')),
      h('div', { class: 'kegrow muted' }, h('span', {}, t('keg.name')), h('span', {}, t('keg.volume')), h('span', {}, t('keg.glass')), h('span', {}), h('span', {})),
      kbox,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => { if (kbox.children.length >= 3) { kmsg.className = 'msg error'; kmsg.textContent = t('error.too_many_kegs'); return; } kbox.append(kegRow()); } }, t('keg.add')), h('button', { type: 'button', class: 'primary', onclick: saveKegs }, t('common.save'))), kmsg));
  await loadKegs();
});
