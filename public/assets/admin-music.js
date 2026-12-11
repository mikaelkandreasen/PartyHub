'use strict';

// Music tab: the Sonos speaker (local network) and the scenes (a favorite and a volume in one tap).
ADMIN.register('music', 'tab.music', async (box) => {
  const { t, api, h, errorText } = PH;
  const st = await api('/api/settings');
  const host = h('input', { value: st.sonosHost, maxlength: 80, placeholder: '192.168.1.50', autocapitalize: 'off', spellcheck: 'false', 'aria-label': t('music.host') });
  const maxv = h('input', { type: 'number', min: 10, max: 100, value: st.sonosMaxVolume, 'aria-label': t('music.max_volume') });
  const msg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { msg.className = `msg ${cls}`; msg.textContent = text; };
  const code = (ex) => { const k = `error.${ex.code}`; return t(k) === k ? errorText(ex) : t(k); };

  async function test() {
    try {
      const r = await api('/api/music/test', { method: 'POST', body: { host: host.value.trim() } });
      say('ok', t('music.test_ok', { rooms: r.status.rooms.join(' + ') }));
    } catch (ex) { say('error', code(ex)); }
  }
  async function saveHost() {
    try { await ADMIN.saveSettings({ sonosHost: host.value.trim(), sonosMaxVolume: Number(maxv.value) }); say('ok', t('barcfg.saved')); } catch (ex) { say('error', code(ex)); }
  }

  // ---- scenes
  const favList = h('datalist', { id: 'favs' });
  const sbox = h('div', {});
  const smsg = h('p', { class: 'msg', role: 'status' });
  function sceneRow(s = { emoji: '🎵', name: '', favorite: '', volume: 30 }) {
    const row = h('div', { class: 'scenerow' },
      h('input', { class: 'emoji', value: s.emoji, maxlength: 8, 'aria-label': t('links.icon') }),
      h('input', { class: 'name', value: s.name, maxlength: 40, placeholder: t('music.scene_name'), 'aria-label': t('music.scene_name') }),
      h('input', { class: 'fav', value: s.favorite, maxlength: 120, list: 'favs', placeholder: t('music.scene_fav'), 'aria-label': t('music.scene_fav') }),
      h('input', { class: 'vol', type: 'number', min: 0, max: 100, value: s.volume ?? '', placeholder: t('music.volume'), 'aria-label': t('music.volume') }),
      h('button', { type: 'button', class: 'danger', onclick: () => row.remove() }, t('common.remove')));
    return row;
  }
  async function saveScenes() {
    const scenes = [...sbox.children].map((r) => ({ emoji: r.querySelector('.emoji').value, name: r.querySelector('.name').value, favorite: r.querySelector('.fav').value, volume: r.querySelector('.vol').value === '' ? null : Number(r.querySelector('.vol').value) }));
    try { await api('/api/scenes', { method: 'PUT', body: { scenes } }); smsg.className = 'msg ok'; smsg.textContent = t('music.scenes_saved'); } catch (ex) { smsg.className = 'msg error'; smsg.textContent = ex.code === 'invalid_scene' ? t('error.invalid_scene') : errorText(ex); }
  }

  const djOn = h('input', { type: 'checkbox', onchange: async () => { try { await api('/api/requests/config', { method: 'PUT', body: { enabled: djOn.checked } }); } catch (ex) { djOn.checked = !djOn.checked; } } });
  const djBox = h('label', { class: 'check' }, djOn, h('span', {}, t('requests.admin_on')));
  api('/api/requests').then((r) => { djOn.checked = r.enabled; }).catch(() => {});
  box.replaceChildren(h('h2', {}, t('music.admin_title')),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('music.admin_intro')),
      h('label', {}, t('music.host')), host, h('label', {}, t('music.max_volume')), maxv,
      h('div', { class: 'row', style: 'margin-top:.75rem' }, h('button', { type: 'button', onclick: test }, t('music.test')), h('button', { type: 'button', class: 'primary', onclick: saveHost }, t('common.save'))), msg),
    h('h2', {}, t('requests.admin_title')),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('requests.admin_intro')), djBox),
    h('h2', {}, t('music.scenes')),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('music.scenes_intro')), sbox,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => sbox.append(sceneRow()) }, t('music.scene_add')), h('button', { type: 'button', class: 'primary', onclick: saveScenes }, t('common.save'))), smsg), favList);

  sbox.replaceChildren(...(await api('/api/scenes')).scenes.map(sceneRow));
  api('/api/music').then((m) => { if (m.favorites) favList.replaceChildren(...m.favorites.map((f) => h('option', { value: f.title }))); }).catch(() => {});
});
