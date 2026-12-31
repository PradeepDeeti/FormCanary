'use strict';
const el = id => document.getElementById(id);
const version = chrome.runtime.getManifest().version;
el('version').textContent = 'v' + version;
const origins = FormCanary.hosts;
const sync = () => chrome.runtime.sendMessage({ type: 'sync' });
let activeTab;
let previous = '';
let busy = false;
let refreshTimer;

function status(on) {
  clearTimeout(refreshTimer);
  el('loading').hidden = true;
  el('off').hidden = on;
  el('current').hidden = !on;
  el('disable').hidden = !on;
  el('error').hidden = true;
}
function problem(text) {
  el('error').textContent = text;
  el('error').hidden = false;
}
function paint(data) {
  clearTimeout(refreshTimer);
  if (!data.unavailable && data.version !== version) {
    data = { unavailable:'Reload this page to start the updated version of FormCanary, then edit the email field again.' };
  }
  // Opening the toolbar popup can blur a field and trigger a request.
  // Keep the visible popup current while that request is being checked.
  if (data.enabled && !el('current').hidden && document.visibilityState === 'visible') {
    refreshTimer = setTimeout(async () => {
      try {
        const next = await talk('snapshot');
        if (next && !busy && !el('current').hidden) paint(next);
      } catch { /* The tab may have navigated or closed. */ }
    },1000);
  }
  const state = JSON.stringify(data);
  if (previous === state) return;
  previous = state;
  FormCanaryPanel.draw(el('current'), data, async () => {
    try { paint(await talk('clear')); } catch { await inspectPage(); }
  });
}
function talk(type) {
  return chrome.tabs.sendMessage(activeTab.id, { type }, { frameId: 0 });
}
async function inspectPage() {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id || !FormCanary.supported(activeTab.url)) {
    paint({ unavailable: 'Open an HTTPS page to start. Browser settings, extension pages and most HTTP sites are excluded.' });
    return;
  }
  try {
    let data;
    try { data = await talk('snapshot'); } catch { /* Already open before opt-in. */ }
    if (!data) {
      await chrome.scripting.executeScript({ target: { tabId: activeTab.id }, files: ['monitor.js'] });
      data = await talk('snapshot');
    }
    if (!data) throw new Error();
    paint(data);
  } catch {
    paint({ unavailable: 'Reload the page and try again. Chrome restricts monitoring on some pages, including the Web Store.' });
  }
}
async function refresh() {
  const granted = await chrome.permissions.contains({ origins });
  const result = await sync();
  const on = granted && result.enabled;
  status(on);
  if (on) await inspectPage();
  else if (granted) {
    el('disable').hidden = false;
    problem('Access is granted, but monitoring could not start. Turn it off and try again.');
  }
}
async function change(turnOn) {
  if (busy) return;
  busy = true;
  el('enable').disabled = el('disable').disabled = true;
  try {
    // Chrome requires request() to be invoked directly from the button click.
    const ok = turnOn ? await chrome.permissions.request({ origins }) : await chrome.permissions.remove({ origins });
    previous = '';
    await refresh();
    if (!ok) problem(turnOn ? 'Site access was declined. Alerts remain off.' : 'Check site access in Chrome’s extension settings.');
  } catch {
    problem('Could not change access. Review FormCanary in Chrome’s extension settings.');
  } finally {
    busy = false;
    el('enable').disabled = el('disable').disabled = false;
  }
}
el('enable').addEventListener('click', () => change(true));
el('disable').addEventListener('click', () => change(false));
el('demo').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('demo.html') }));
el('info').addEventListener('click', () => el('details').showModal());
el('close').addEventListener('click', () => el('details').close());
refresh().catch(() => {
  status(false);
  problem('Could not check monitoring. Reopen the popup to retry.');
});
