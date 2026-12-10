'use strict';

(async () => {
  const { t, api, errorText } = PH;
  await PH.initI18n();
  const form = document.getElementById('form');
  const form2 = document.getElementById('form2');
  const err = document.getElementById('err');
  const err2 = document.getElementById('err2');
  let ticket = null;
  const back = new URLSearchParams(location.search).get('back') || '';
  if (back === '/bar') { const a = document.getElementById('back'); a.href = back; a.hidden = false; }
  const done = () => {
    const next = new URLSearchParams(location.search).get('next') || '/admin';
    location.href = next.startsWith('/') && !next.startsWith('//') ? next : '/admin';
  };

  // Bartender PIN (shared PIN for the bar view only) next to the admin sign-in. Shown when the admin has set a PIN.
  const formpin = document.getElementById('formpin');
  const mode = new URLSearchParams(location.search).get('mode');
  try {
    const me = await api('/api/me', { redirectOn401: false });
    if (me.pinLogin) {
      document.getElementById('modes').hidden = false;
      document.getElementById(mode === 'bar' ? 'm_bar' : 'm_admin').classList.add('on');
      if (mode === 'bar') { form.hidden = true; formpin.hidden = false; document.getElementById('pin').focus(); }
    }
  } catch { /* the admin form still works */ }
  formpin.addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('errpin').textContent = '';
    try {
      await api('/api/bar/login', { method: 'POST', body: { pin: document.getElementById('pin').value }, redirectOn401: false });
      location.href = '/bar';
    } catch (ex) {
      document.getElementById('errpin').textContent = ex.code === 'wrong_pin' ? t('login.wrong_pin') : errorText(ex);
      document.getElementById('pin').select();
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    try {
      const r = await api('/api/login', { method: 'POST', body: { password: document.getElementById('pw').value }, redirectOn401: false });
      if (r.twofa) {
        ticket = r.ticket;
        form.hidden = true; form2.hidden = false;
        document.getElementById('code').focus();
        return;
      }
      done();
    } catch (ex) {
      err.textContent = ex.code === 'wrong_password' ? t('login.wrong_password') : errorText(ex);
    }
  });

  form2.addEventListener('submit', async (e) => {
    e.preventDefault();
    err2.textContent = '';
    try {
      await api('/api/login/2fa', { method: 'POST', body: { ticket, code: document.getElementById('code').value }, redirectOn401: false });
      done();
    } catch (ex) {
      if (ex.code === 'ticket_expired') { form2.hidden = true; form.hidden = false; err.textContent = t('login.expired'); return; }
      err2.textContent = ex.code === 'wrong_code' ? t('login.wrong_code') : errorText(ex);
      document.getElementById('code').select();
    }
  });
})();
