'use strict';
importScripts('inspect.js', 'shared.js');

const id = 'formcanary-monitor';
const scripts = [
  { id, js:['monitor.js'], world:'ISOLATED' },
  { id:'formcanary-beacon', js:['beacon.js'], world:'MAIN' }
].map(script => ({
  ...script, matches:FormCanary.pages, allFrames:false, runAt:'document_start', persistAcrossSessions:true
}));
const origins = FormCanary.hosts;
const filters = { urls: origins, types: ['xmlhttprequest', 'image', 'ping', 'other'] };
const popup = chrome.runtime.getURL('popup.html');
let enabled = false;
let needsShutdown = false;
let generation = 0;
// Cache by document, never by URL. A service worker restart is a cache miss:
// ask the exact isolated content script whether it has an active field.
const watching = new Map();
const send = (tabId, documentId, data) => chrome.tabs.sendMessage(tabId, data, { documentId });

function remember(tabId, documentId, active, scope) {
  if (watching.size >= 256) watching.delete(watching.keys().next().value);
  watching.set(tabId, { documentId, until: active ? Date.now() + FormCanary.ttl : 0,
    scope:active && typeof scope === 'string' && scope.length === 36 ? scope : null });
}

async function armed({ tabId, documentId }) {
  const cache = watching.get(tabId);
  if (cache?.documentId === documentId) {
    if (!cache.until) return false;
    if (cache.until > Date.now()) return true;
    // Edits are throttled. Recheck the document at the end of the window.
    watching.delete(tabId);
  }
  const response = await send(tabId, documentId, { type: 'armed' });
  const latest = watching.get(tabId);
  if (latest?.documentId === documentId) return latest.until > Date.now();
  remember(tabId, documentId, response?.active === true, response?.scope);
  return response?.active === true;
}

async function badge(tabId, count) {
  if (count) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#B43E20' });
  await chrome.action.setBadgeText({ tabId, text: count ? String(count) : '' });
}

async function inspect(details) {
  if (details.tabId < 0 || details.frameId !== 0 || !details.documentId ||
      (details.documentLifecycle && details.documentLifecycle !== 'active') ||
      !FormCanary.supported(details.initiator)) return;
  await ready;
  const current = generation;
  if (!enabled || !await armed(details) || current !== generation) return;
  const watch = watching.get(details.tabId);
  if (watch?.documentId !== details.documentId || !watch.until) return;
  let message = await FormCanaryInspector.inspect(details);
  if (message?.type === 'opaquePing' && watch.scope) {
    message.endpoint = await FormCanaryInspector.endpointTag(watch.scope,details.url);
  }
  if (!enabled || current !== generation) return;
  if (!message) {
    // An ordinary non-match can still establish that the listener is working.
    // Send at most two anonymous status changes per active cache entry.
    const beacon = details.type === 'ping' && details.method === 'POST';
    if (details.method === 'OPTIONS' || watch.activity === 'beacon' || (watch.activity && !beacon)) return;
    watch.activity = beacon ? 'beacon' : 'request';
    message = {type:'activity', at:details.timeStamp, beacon};
  }
  const result = await send(details.tabId, details.documentId, message);
  if (result?.count && current === generation && watching.get(details.tabId)?.documentId === details.documentId) {
    await badge(details.tabId, result.count);
  }
}

// Chrome refuses even a non-blocking listener with only ungranted optional
// hosts. Permission and runtime listeners below are synchronous wake points.
function onRequest(details) {
  inspect(details).catch(() => {});
}

function stopListening() {
  const before = chrome.webRequest.onBeforeRequest;
  if (enabled || before.hasListener(onRequest)) needsShutdown = true;
  enabled = false;
  generation++;
  watching.clear();
  if (before.hasListener(onRequest)) before.removeListener(onRequest);
}

async function reconcile() {
  const granted = await chrome.permissions.contains({ origins });
  if (!granted) stopListening();
  else {
    needsShutdown = false;
    const before = chrome.webRequest.onBeforeRequest;
    if (!before.hasListener(onRequest)) before.addListener(onRequest, filters, ['requestBody']);
  }
  const ids = scripts.map(script => script.id);
  const present = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (granted) {
    const missing = scripts.filter(script => !present.some(item => item.id === script.id));
    const changed = scripts.filter(script => present.some(item =>
      item.id === script.id && item.js?.join() !== script.js.join()));
    if (changed.length) await chrome.scripting.updateContentScripts(changed);
    if (missing.length) {
      try {
        await chrome.scripting.registerContentScripts(missing);
      } catch (error) {
        // In split incognito mode, the peer worker can register the same IDs concurrently.
        const current = await chrome.scripting.getRegisteredContentScripts({ ids });
        const readyNow = scripts.every(script => current.some(item =>
          item.id === script.id && item.js?.join() === script.js.join()));
        if (!readyNow) throw error;
      }
    }
  } else {
    if (present.length) {
      try {
        await chrome.scripting.unregisterContentScripts({ ids:present.map(item => item.id) });
      } catch (error) {
        const current = await chrome.scripting.getRegisteredContentScripts({ ids });
        if (current.length) throw error;
      }
    }
    if (present.length || needsShutdown) {
      needsShutdown = false;
      const tabs = await chrome.tabs.query({});
      await Promise.allSettled(tabs.flatMap(tab => [
        chrome.tabs.sendMessage(tab.id, { type: 'shutdown' }, { frameId: 0 }),
        badge(tab.id, 0)
      ]));
    }
  }
  enabled = granted;
  return enabled;
}

// Serialize permission events and popup actions. Do not log request details or
// exception messages: they could carry sensitive input from an untrusted page.
let ready = Promise.resolve();
function syncAccess() {
  ready = ready.then(reconcile, reconcile).catch(() => {
    stopListening();
    return false;
  });
  return ready;
}

chrome.permissions.onAdded.addListener(syncAccess);
chrome.permissions.onRemoved.addListener(() => {
  needsShutdown = true;
  stopListening();
  syncAccess();
});
chrome.tabs.onRemoved.addListener(tabId => watching.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') {
    watching.delete(tabId);
    badge(tabId, 0).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || sender.id !== chrome.runtime.id) return;
  if (message.type === 'demoStatus' && sender.url?.split('#')[0] === chrome.runtime.getURL('demo.html')) {
    ready.then(() => respond({ listening: enabled && chrome.webRequest.onBeforeRequest.hasListener(onRequest) }));
    return true;
  }
  if (sender.url === popup && message.type === 'sync') {
    syncAccess().then(on => respond({ enabled: on }));
    return true;
  }
  if (!sender.tab || sender.frameId !== 0 || !sender.documentId || !FormCanary.supported(sender.url)) return;
  const tabId = sender.tab.id;
  if (message.type === 'interest') {
    remember(tabId, sender.documentId, message.active === true, message.scope);
  } else if (message.type === 'resetBadge') {
    badge(tabId, 0).catch(() => {});
  }
});

syncAccess();
