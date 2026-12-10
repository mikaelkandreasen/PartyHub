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
