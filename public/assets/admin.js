'use strict';

// Admin shell: tabs (the other admin-*.js files register their tab here) and the Drinks tab itself.
window.ADMIN = (() => {
  const sections = [];
  return {
    sections,
    register(id, titleKey, render) { sections.push({ id, titleKey, render }); },
    // the server only changes the keys sent, so one tab never overwrites another tab's values
    async saveSettings(patch) {
      return PH.api('/api/settings', { method: 'PUT', body: patch });
    },
    // pictures from a phone can be several MB: scale to 640 px and re-encode before upload
    async shrink(file) {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('image'))), 'image/jpeg', 0.82));
    },
  };
})();

ADMIN.register('drinks', 'tab.drinks', async (box) => {
  const { t, api, h, errorText } = PH;
  let drinks = [];
  let pendingImage = null;

  const msg = h('p', { class: 'msg', role: 'status' });
  const tbody = h('tbody', {});
  const empty = h('p', { class: 'muted', hidden: true }, t('drinks.empty'));
  const catList = h('datalist', { id: 'cats' });

  // ---- drink editor
  const f = {
    name: h('input', { maxlength: 80, required: true }),
    emoji: h('input', { maxlength: 8, placeholder: '🍹' }),
    category: h('input', { maxlength: 40, list: 'cats' }),
    glass: h('input', { maxlength: 80 }),
    garnish: h('input', { maxlength: 120 }),
    ingredients: h('textarea', { class: 'tall', placeholder: t('drinks.hint_ingredients') }),
    steps: h('textarea', { class: 'tall' }),
    note: h('textarea', { maxlength: 500 }),
    active: h('input', { type: 'checkbox' }),
  };
  const dlgErr = h('p', { class: 'error', role: 'alert' });
  const dlgTitle = h('h2', {});
  const preview = h('img', { alt: '', hidden: true });
  const fileIn = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { pendingImage = await ADMIN.shrink(file); preview.src = URL.createObjectURL(pendingImage); preview.hidden = false; removeImg.hidden = false; } catch { dlgErr.textContent = t('error.invalid_image'); }
  } });
  const removeImg = h('button', { type: 'button', class: 'danger', onclick: () => { pendingImage = 'remove'; preview.hidden = true; removeImg.hidden = true; } }, t('drinks.image_remove'));
  let editing = null;
  const dlg = h('dialog', {}, h('form', { method: 'dialog', onsubmit: save },
    dlgTitle,
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, t('drinks.field_name')), f.name), h('div', {}, h('label', {}, t('drinks.field_emoji')), f.emoji)),
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, t('drinks.field_category')), f.category), h('div', {}, h('label', {}, t('drinks.field_glass')), f.glass)),
    h('label', {}, t('drinks.field_garnish')), f.garnish,
    h('label', {}, t('drinks.field_image')),
    h('div', { class: 'imgbox' }, preview, h('button', { type: 'button', onclick: () => fileIn.click() }, t('drinks.image_choose')), removeImg, fileIn),
    h('label', {}, t('drinks.field_ingredients')), f.ingredients,
    h('p', { class: 'muted' }, t('drinks.alcohol_hint')),
    h('label', {}, t('drinks.field_steps')), f.steps,
    h('label', {}, t('drinks.field_note')), f.note,
    h('label', { class: 'check' }, f.active, h('span', {}, t('drinks.field_active'))),
    dlgErr,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dlg.close() }, t('common.cancel')), h('button', { class: 'primary', type: 'submit' }, t('common.save')))));
  const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

  function edit(d) {
    editing = d; pendingImage = null;
    dlgErr.textContent = '';
    dlgTitle.textContent = d ? t('drinks.edit_title') : t('drinks.new_title');
    f.name.value = d ? d.name : ''; f.emoji.value = d ? d.emoji : '';
    f.category.value = d ? d.category : ''; f.glass.value = d ? d.glass : ''; f.garnish.value = d ? d.garnish : '';
    f.ingredients.value = d ? d.ingredients.join('\n') : ''; f.steps.value = d ? d.steps.join('\n') : '';
    f.note.value = d ? d.note : ''; f.active.checked = d ? d.active : true;
    preview.hidden = !(d && d.image); preview.src = d && d.image ? d.image : ''; removeImg.hidden = preview.hidden;
    dlg.showModal();
    f.name.focus();
  }
  async function save(e) {
    e.preventDefault();
    const body = { name: f.name.value, emoji: f.emoji.value, category: f.category.value, glass: f.glass.value, garnish: f.garnish.value,
      ingredients: lines(f.ingredients.value), steps: lines(f.steps.value), note: f.note.value, active: f.active.checked };
    try {
      const saved = editing ? await api(`/api/drinks/${encodeURIComponent(editing.id)}`, { method: 'PUT', body }) : await api('/api/drinks', { method: 'POST', body });
      const url = `/api/drinks/${encodeURIComponent(saved.id)}/image`;
      if (pendingImage === 'remove') await api(url, { method: 'DELETE' });
      else if (pendingImage) await api(url, { method: 'PUT', raw: pendingImage });
      dlg.close();
      await load();
    } catch (ex) { dlgErr.textContent = errorText(ex); }
  }

  async function toggle(d, active) {
    try { await api(`/api/drinks/${encodeURIComponent(d.id)}`, { method: 'PUT', body: { ...d, active } }); await load(); }
    catch (ex) { msg.className = 'msg error'; msg.textContent = errorText(ex); }
  }
  async function remove(d) {
    if (!confirm(t('drinks.delete_confirm', { name: d.name }))) return;
    try { await api(`/api/drinks/${encodeURIComponent(d.id)}`, { method: 'DELETE' }); await load(); }
    catch (ex) { msg.className = 'msg error'; msg.textContent = errorText(ex); }
  }
  const alc = (a) => (a ? `${PH.fmtNum(a.units)} ${t('drinks.units')}${a.abv === null ? '' : ` · ${PH.fmtNum(a.abv)}%`}` : '–');

  async function load() {
    try {
      drinks = (await api('/api/drinks')).drinks;
      tbody.replaceChildren(...drinks.map((d) => h('tr', {},
        h('td', { class: 'emoji-cell' }, d.image ? h('img', { class: 'thumb-admin', src: d.image, alt: '' }) : d.emoji), h('td', {}, h('strong', {}, d.name)), h('td', {}, d.category),
        h('td', {}, String(d.ingredients.length)), h('td', {}, alc(d.alcohol)),
        h('td', {}, h('input', { type: 'checkbox', checked: d.active, 'aria-label': t('drinks.shown'), onchange: (e) => toggle(d, e.target.checked) })),
        h('td', { class: 'actions' }, h('button', { onclick: () => edit(d) }, t('common.edit')), h('button', { class: 'danger', onclick: () => remove(d) }, t('common.delete'))))));
      catList.replaceChildren(...[...new Set(drinks.map((d) => d.category))].map((c) => h('option', { value: c })));
      empty.hidden = drinks.length > 0;
    } catch (ex) { msg.className = 'msg error'; msg.textContent = errorText(ex); }
  }

  // ---- quick links
  const linksBox = h('div', {});
  const linksMsg = h('p', { class: 'msg', role: 'status' });
  function linkRow(l = { icon: '🔗', label: '', url: '' }) {
    const row = h('div', { class: 'linkrow' },
      h('input', { class: 'icon', value: l.icon, maxlength: 8, 'aria-label': t('links.icon') }),
      h('input', { class: 'label', value: l.label, maxlength: 40, placeholder: t('links.label'), 'aria-label': t('links.label') }),
      h('input', { class: 'url', value: l.url, maxlength: 300, placeholder: 'https://…', 'aria-label': t('links.url'), inputmode: 'url', autocapitalize: 'off' }),
      h('button', { type: 'button', class: 'danger', onclick: () => row.remove() }, t('common.remove')));
    return row;
  }
  async function loadLinks() {
    const { links } = await api('/api/links');
    linksBox.replaceChildren(...links.map(linkRow));
  }
  async function saveLinks() {
    const links = [...linksBox.children].map((r) => ({ icon: r.querySelector('.icon').value, label: r.querySelector('.label').value, url: r.querySelector('.url').value.trim() }));
    try {
      await api('/api/links', { method: 'PUT', body: { links } });
      linksMsg.className = 'msg ok'; linksMsg.textContent = t('links.saved');
    } catch (ex) { linksMsg.className = 'msg error'; linksMsg.textContent = ex.code === 'invalid_link' ? t('error.invalid_link') : errorText(ex); }
  }

  box.replaceChildren(
    h('div', { class: 'row between' }, h('h2', {}, t('drinks.title')),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: '/recipes', target: '_blank', rel: 'noopener' }, t('drinks.recipe_book')), h('a', { class: 'btn', href: '/bar' }, t('drinks.open_bar')), h('button', { class: 'primary', onclick: () => edit(null) }, t('drinks.new')))),
    msg,
    h('div', { class: 'card', style: 'overflow-x:auto' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}), ['drinks.name', 'drinks.category', 'drinks.ingredients', 'drinks.alcohol', 'drinks.shown'].map((k) => h('th', {}, t(k))), h('th', {}))),
      tbody), empty),
    h('h2', {}, t('links.title')),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, t('links.intro')), linksBox,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => linksBox.append(linkRow()) }, t('links.add')), h('button', { type: 'button', class: 'primary', onclick: saveLinks }, t('links.save'))), linksMsg),
    dlg, catList);
  await load();
  await loadLinks().catch((ex) => { linksMsg.className = 'msg error'; linksMsg.textContent = errorText(ex); });
});

// ---- shell: tabs by hash
document.addEventListener('DOMContentLoaded', async () => {
  const { t, h } = PH;
  await PH.initI18n();
  await PH.renderHeader();
  const main = document.getElementById('main');
  const box = h('div', {});
  const tabs = h('nav', { class: 'tabs', 'aria-label': t('nav.admin') }, ADMIN.sections.map((s) => h('a', { href: `#${s.id}`, 'data-id': s.id }, t(s.titleKey))));
  const banner = h('div', { class: 'alertbanner', hidden: true, role: 'alert' });
  main.replaceChildren(banner, tabs, box);
  // open alarms from the monitoring show above the tabs on every admin page
  async function alarms() {
    try {
      const { alerts } = await PH.api('/api/alerts');
      banner.hidden = !alerts.length;
      banner.replaceChildren(h('strong', {}, `⚠ ${t('monitor.banner', { n: alerts.length })} `), alerts.slice(0, 3).map((a) => a.message).join(' · '), ' ', h('a', { href: '#monitor' }, t('monitor.open')));
    } catch { banner.hidden = true; }
  }
  alarms(); setInterval(alarms, 30000);
  async function show() {
    const cur = ADMIN.sections.find((s) => s.id === location.hash.slice(1)) || ADMIN.sections[0];
    for (const a of tabs.children) a.classList.toggle('on', a.dataset.id === cur.id);
    box.replaceChildren(h('p', { class: 'muted' }, t('common.loading')));
    const inner = h('div', {});
    try { await cur.render(inner); } catch (ex) { inner.replaceChildren(h('p', { class: 'error' }, PH.errorText(ex))); }
    box.replaceChildren(inner);
  }
  window.addEventListener('hashchange', show);
  show();
});
