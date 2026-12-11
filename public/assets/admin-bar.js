'use strict';

// Bar tab: bartender PIN, lock time and the kegs (draught beer).
ADMIN.register('bar', 'tab.bar', async (box) => {
  const { t, api, h, errorText } = PH;
  let st = await api('/api/settings');

  // ---- bartenders: each has a name and an own PIN
  const pmsg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { pmsg.className = `msg ${cls}`; pmsg.textContent = text; };
  const codeText = (ex) => (ex.code && t(`error.${ex.code}`) !== `error.${ex.code}` ? t(`error.${ex.code}`) : errorText(ex));
  const bbox = h('div', {});
  const newName = h('input', { maxlength: 30, placeholder: t('bartenders.name'), 'aria-label': t('bartenders.name') });
  const newPin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 12, autocomplete: 'new-password', placeholder: t('barcfg.pin'), 'aria-label': t('barcfg.pin') });
  const run = async (fn, ok) => { try { await fn(); if (ok) say('ok', ok); await loadBartenders(); } catch (ex) { say('error', codeText(ex)); } };
  async function loadBartenders() {
    const { bartenders } = await api('/api/bartenders');
    bbox.replaceChildren(bartenders.length ? h('div', {}, bartenders.map((b) => {
      const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 12, autocomplete: 'new-password', placeholder: t('bartenders.new_pin'), 'aria-label': t('bartenders.new_pin') });
      return h('div', { class: 'brow' },
        h('strong', { class: b.active ? '' : 'muted' }, b.name, b.active ? '' : ` (${t('bartenders.off')})`, b.weakPin ? h('span', { class: 'weak', title: t('bartenders.weak_hint') }, ` ⚠ ${t('bartenders.weak')}`) : ''), pin,
        h('button', { type: 'button', onclick: () => run(() => api(`/api/bartenders/${b.id}`, { method: 'PUT', body: { pin: pin.value } }), t('bartenders.pin_saved')) }, t('bartenders.change_pin')),
        h('button', { type: 'button', onclick: () => run(() => api(`/api/bartenders/${b.id}`, { method: 'PUT', body: { active: !b.active } })) }, b.active ? t('bartenders.switch_off') : t('bartenders.switch_on')),
        h('button', { type: 'button', class: 'danger', onclick: () => { if (confirm(t('bartenders.delete_confirm', { name: b.name }))) run(() => api(`/api/bartenders/${b.id}`, { method: 'DELETE' })); } }, t('common.delete')));
    })) : h('p', { class: 'muted' }, t('bartenders.none')));
  }
  const lock = h('input', { type: 'number', min: 0, max: 240, value: st.lockMinutes, 'aria-label': t('barcfg.lock') });
  const pinCard = h('div', { class: 'card' }, h('p', { class: 'muted' }, t('bartenders.intro')), bbox,
    h('div', { class: 'brow add' }, newName, newPin,
      h('button', { class: 'primary', type: 'button', onclick: () => run(async () => { await api('/api/bartenders', { method: 'POST', body: { name: newName.value, pin: newPin.value } }); newName.value = ''; newPin.value = ''; }, t('bartenders.added')) }, t('bartenders.add'))),
    h('label', {}, t('barcfg.lock')), lock, h('p', { class: 'muted' }, t('barcfg.lock_hint')),
    h('button', { class: 'primary', type: 'button', onclick: async () => {
      try { st = await ADMIN.saveSettings({ lockMinutes: Number(lock.value) }); say('ok', t('barcfg.saved')); } catch (ex) { say('error', errorText(ex)); }
    } }, t('common.save')), pmsg);
  await loadBartenders();

  // ---- kegs
  const kmsg = h('p', { class: 'msg', role: 'status' });
  const kbox = h('div', {});
  function kegRow(k = { name: '', volumeL: 30, glassCl: 40, active: true }) {
    const row = h('div', { class: 'kegrow', 'data-id': k.id || '' },
      h('label', { class: 'fld' }, h('span', {}, t('keg.name')), h('input', { class: 'name', value: k.name, maxlength: 40, placeholder: t('keg.name') })),
      h('label', { class: 'fld' }, h('span', {}, t('keg.glass')), h('input', { class: 'glass', type: 'number', min: 5, max: 100, step: 'any', value: k.glassCl })),
      h('label', { class: 'fld' }, h('span', {}, t('keg.volume')), h('input', { class: 'vol', type: 'number', min: 1, max: 200, step: 'any', value: k.volumeL })),
      h('label', { class: 'check kact' }, h('input', { class: 'act', type: 'checkbox', checked: k.active }), h('span', {}, t('keg.active'))),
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
      kbox,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => { if (kbox.children.length >= 20) { kmsg.className = 'msg error'; kmsg.textContent = t('error.too_many_kegs'); return; } kbox.append(kegRow()); } }, t('keg.add')), h('button', { type: 'button', class: 'primary', onclick: saveKegs }, t('common.save'))), kmsg));
  await loadKegs();
});
