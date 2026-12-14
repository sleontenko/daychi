// Two existing sign-in modes: the Cabinet browser session (cookie, invisible to JS)
// and the invitation bearer already shared with the web wiki on this origin.
const CABINET = { production: 'https://xuanxue.su', staging: 'https://staging.xuanxue.su' };
const TOKEN_KEY = 'daychee-web-token';

export function createSession({ dataset, storage, location, fetch: request }) {
  const cabinet = dataset.cabinetWeb === '1' ? CABINET[dataset.cabinetProfile] : null;
  if (dataset.cabinetWeb === '1' && !cabinet) throw new Error('Invalid web profile');
  let token = null;
  try { token = cabinet ? null : storage.getItem(TOKEN_KEY); } catch { /* private mode */ }
  const remember = value => {
    token = value;
    try { value ? storage.setItem(TOKEN_KEY, value) : storage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
  };
  return {
    cabinet,
    signedIn: () => Boolean(cabinet || token),
    entry: () => cabinet + '/wiki?' + new URLSearchParams({ returnTo: location.pathname + location.hash }),
    home: () => cabinet + '/',
    logoutUrl: () => cabinet + '/logout',
    async check() {
      const response = await request('/api/wiki/session', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw { status: response.status };
    },
    async get(path) {
      let response;
      try {
        response = await request(path, { cache: 'no-store', credentials: 'same-origin', redirect: 'error',
          headers: token ? { Authorization: 'Bearer ' + token } : {} });
      } catch { throw { status: 0 }; }
      if (response.status === 401 && !cabinet) remember(null);
      if (!response.ok) throw { status: response.status };
      return response.json();
    },
    async redeem(raw) {
      const value = raw.trim(), code = value.includes('#') ? value.slice(value.lastIndexOf('#') + 1) : value;
      let response;
      try {
        response = await request('/api/access/redeem-code', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      } catch { return 'Нет связи с сервером. Проверьте интернет.'; }
      const body = await response.json().catch(() => ({}));
      if (response.ok && body.token) { remember(body.token); return null; }
      return { 429: 'Слишком много попыток. Повторите через 10 минут.',
        422: 'Проверьте код приглашения: 12 букв и цифр.' }[response.status] ||
        ({ used: 'Этот код уже использован. Попросите новое приглашение.',
          expired: 'Срок приглашения истёк. Попросите новое.' }[body.detail?.code] || 'Код не подошёл. Попросите новое приглашение.');
    },
    async logout() {
      try { await request('/api/access/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch { /* local sign-out still applies */ }
      remember(null);
    },
  };
}
