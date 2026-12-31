// Shared by the isolated content script, service worker and offline demonstration.
const FormCanary = (() => {
  'use strict';

  const hosts = ['https://*/*', 'http://*/*'];
  const pages = ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'];
  const ttl = 5 * 60 * 1000;

  function supported(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
    } catch { return false; }
  }

  function addNotice(list, notice) {
    const same = item => item.host === notice.host && item.part === notice.part && item.via === notice.via &&
      item.correlated === notice.correlated;
    const previous = list.find(same);
    const item = { ...notice, count: Math.min((previous?.count || 0) + 1, 999) };
    const items = [item, ...list.filter(old => !same(old))].sort((a, b) => b.at - a.at).slice(0, 10);
    return { items, announce: !previous || notice.at - previous.at >= 15000 };
  }

  return Object.freeze({ hosts, pages, ttl, supported, addNotice });
})();
