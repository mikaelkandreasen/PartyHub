'use strict';

// Display tab: the secret link for a TV or second screen, which parts to show, and where the karaoke queue and the photos come from.
ADMIN.register('display', 'tab.display', async (box) => {
  const { t, api, h, errorText } = PH;
  const msg = h('p', { class: 'msg', role: 'status' });
  const say = (cls, text) => { msg.className = `msg ${cls}`; msg.textContent = text; };
  const codeText = (ex) => (ex.code && t(`error.${ex.code}`) !== `error.${ex.code}` ? t(`error.${ex.code}`) : errorText(ex));
  const WIDGETS = ['top', 'ready', 'music', 'karaoke', 'photos', 'qr'];
  let cfg = await api('/api/display/config');
  const root = h('div', {});

  function render() {
    const w = Object.fromEntries(WIDGETS.map((k) => [k, h('input', { type: 'checkbox', checked: cfg.widgets[k] })]));
    const ke = { url: h('input', { type: 'url', value: cfg.ke.url, placeholder: 'http://192.168.1.64:3000', maxlength: 200 }), user: h('input', { value: cfg.ke.user, maxlength: 80, autocomplete: 'off' }),
      pass: h('input', { type: 'password', placeholder: cfg.ke.passSet ? '••••••••' : '', autocomplete: 'new-password', maxlength: 200 }), room: h('input', { type: 'number', min: 1, value: cfg.ke.room || '' }) };
    const names = h('select', { 'aria-label': t('display.names') }, ['full', 'initial', 'number'].map((v) => h('option', { value: v, selected: cfg.names === v }, t(`display.names_${v}`))));
    const feed = h('input', { type: 'url', value: cfg.photobooth.feed, placeholder: 'https://photobooth.saem.dk/api/display/<token>', maxlength: 300 });
    const keState = cfg.ke.status && cfg.ke.status.configured ? (cfg.ke.status.connected ? `✓ ${t('display.cfg_connected')}` : t('display.cfg_not_connected')) : '';
    const save = async (what) => {
      try {
        cfg = await api('/api/display/config', { method: 'PUT', body: {
          widgets: Object.fromEntries(WIDGETS.map((k) => [k, w[k].checked])), names: names.value,
          ke: { url: ke.url.value.trim(), user: ke.user.value.trim(), pass: ke.pass.value, room: Number(ke.room.value || 0) },
          photobooth: { feed: feed.value.trim() },
        } });
        say('ok', t('display.cfg_saved'));
        if (what) { const r = await api('/api/display/test', { method: 'POST', body: { what } }); say('ok', what === 'karaoke' ? t('display.test_ke_ok', { n: r.queue, songs: r.songs }) : t('display.test_photos_ok', { n: r.photos })); }
        render();
      } catch (ex) { say('error', codeText(ex)); }
    };
    root.replaceChildren(
      h('div', { class: 'card qrbox' }, h('img', { src: QR.svgUri(cfg.url), alt: '' }),
        h('div', {}, h('h3', {}, t('display.cfg_link')), h('p', { class: 'muted' }, t('display.cfg_link_hint')), h('p', {}, h('code', { style: 'word-break:break-all' }, cfg.url)),
          h('p', { class: 'row' }, h('a', { class: 'btn primary', href: cfg.path, target: '_blank', rel: 'noopener' }, t('display.cfg_open')),
            h('button', { type: 'button', class: 'danger', onclick: async () => { if (!confirm(t('display.cfg_renew_confirm'))) return; try { cfg = await api('/api/display/token', { method: 'POST', body: {} }); say('ok', t('display.cfg_renewed')); render(); } catch (ex) { say('error', codeText(ex)); } } }, t('display.cfg_renew'))))),
      h('div', { class: 'card' }, h('h3', {}, t('display.cfg_widgets')), h('div', { class: 'cfggrid' }, WIDGETS.map((k) => h('label', { class: 'check' }, w[k], h('span', {}, t(`display.w_${k}`))))),
        h('label', {}, t('display.names')), names, h('p', { class: 'muted' }, t('display.names_hint')),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => save() }, t('common.save')))),
      h('div', { class: 'card' }, h('h3', {}, t('display.cfg_ke')), h('p', { class: 'muted' }, t('display.cfg_ke_hint')), keState ? h('p', { class: cfg.ke.status.connected ? 'ok' : 'muted' }, keState) : '',
        h('div', { class: 'cfggrid' }, h('div', {}, h('label', {}, t('display.cfg_ke_url')), ke.url), h('div', {}, h('label', {}, t('display.cfg_ke_room')), ke.room), h('div', {}, h('label', {}, t('display.cfg_ke_user')), ke.user), h('div', {}, h('label', {}, t('display.cfg_ke_pass')), ke.pass)),
        h('div', { class: 'row', style: 'margin-top:.75rem' }, h('button', { type: 'button', class: 'primary', onclick: () => save('karaoke') }, t('display.cfg_save_test')))),
      h('div', { class: 'card' }, h('h3', {}, t('display.cfg_photos')), h('p', { class: 'muted' }, t('display.cfg_photos_hint')), h('label', {}, t('display.cfg_feed')), feed,
        h('div', { class: 'row', style: 'margin-top:.75rem' }, h('button', { type: 'button', class: 'primary', onclick: () => save('photos') }, t('display.cfg_save_test')))),
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => save('') }, t('common.save'))), msg);
  }
  box.replaceChildren(h('h2', {}, t('display.cfg_title')), h('p', { class: 'muted' }, t('display.cfg_intro')), root);
  render();
});
