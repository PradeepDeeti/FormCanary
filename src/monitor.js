(() => {
  'use strict';
  const tracker = new FormCanaryTracker();
  const abort = new AbortController();
  const beacons = new FormCanaryBeacons(abort.signal);
  const options = { capture: true, signal: abort.signal };
  let notices = [];
  let gaps = {beacons:0,other:0};
  let activity = 'none';
  let lastInput;
  let timer;
  let toast;
  let lastSignal = 0;
  let lastField;
  let revision = 0;
  let interrupted = false;

  function dismiss() {
    clearTimeout(timer);
    toast?.remove();
    toast = null;
  }

  function announce(item) {
    dismiss();
    if (!document.documentElement) return;
    toast = document.createElement('div');
    toast.style.cssText = 'all:initial!important;position:fixed!important;z-index:2147483647!important;inset:auto 16px 16px auto!important;width:min(355px,calc(100vw - 32px))!important;display:block!important;isolation:isolate!important;color-scheme:light!important;';
    const root = toast.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = [
      'section{position:relative;box-sizing:border-box;font:14px/1.45 system-ui,sans-serif;color:#f6fbfa;background:#102d2b;border:1px solid #4f6b65;border-radius:18px;padding:17px 42px 17px 19px;box-shadow:0 8px 36px #071e2633;text-align:left;direction:ltr}',
      'strong{display:block;font-size:16px;margin:5px 0;color:white}',
      'small{font-size:12px;font-weight:650;letter-spacing:.4px;color:#a8eed0}',
      'bdi{font-weight:600;color:#ffd2a8;overflow-wrap:anywhere}',
      'button{position:absolute;right:7px;top:7px;width:34px;height:34px;border:0;border-radius:50%;font:22px/1 system-ui;cursor:pointer;color:white;background:transparent}',
      'button:hover,button:focus-visible{background:#34504a}'
    ].join('');
    const section = document.createElement('section');
    section.setAttribute('role', 'status');
    section.setAttribute('aria-live', 'polite');
    const brand = document.createElement('small');
    brand.textContent = 'FormCanary';
    const title = document.createElement('strong');
    title.textContent = 'Email in an early request';
    const dest = document.createElement('bdi');
    dest.textContent = item.host;
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss FormCanary alert');
    close.textContent = '×';
    close.addEventListener('click', dismiss);
    section.append(brand, title, 'A request to ', dest, ' included your email before we saw a form submission.', close);
    root.append(style, section);
    document.documentElement.append(toast);
    timer = setTimeout(dismiss, 12000);
  }

  function inform(type, data = {}) {
    try {
      chrome.runtime.sendMessage({ type, ...data }).catch(() => {});
    } catch { stop(); }
  }
  function interest() {
    lastSignal = Date.now();
    const until = tracker.deadline;
    beacons.watch(until);
    inform('interest', {active:!!until,scope:beacons.scope});
  }
  // Never include an exception or field contents in a diagnostic. Drop the
  // affected watch and let the next eligible edit start a clean check.
  function interrupt() {
    if (abort.signal.aborted) return;
    interrupted = true;
    activity = 'none';
    revision++;
    tracker.clear();
    beacons.watch(0);
    lastInput = lastField = null;
    lastSignal = 0;
    inform('interest', {active:false});
  }
  function handleFieldEvent(event) {
    try {
      if (event.type === 'input' || event.type === 'change') edit(event);
      else finish(event);
    } catch { interrupt(); }
  }
  function edit(event) {
    const field = event.composedPath()[0];
    if (!event.isTrusted || !(field instanceof HTMLInputElement)) return;
    // A committed change can be the first signal from autofill. A change
    // following a normal input must not restart the timer on field exit.
    if (event.type === 'change' && lastInput?.deref() === field) {
      lastInput = null;
      return;
    }
    const newField = lastField?.deref() !== field;
    if (!tracker.edit(field)) return;
    interrupted = false;
    if (event.type === 'input') lastInput = new WeakRef(field);
    if (newField || !lastSignal || Date.now() - lastSignal > FormCanary.ttl) activity = 'none';
    if (newField || !lastSignal || Date.now() - lastSignal > 15000) {
      lastField = new WeakRef(field);
      interest();
    }
  }
  function finish(event) {
    if (!event.isTrusted) return;
    const form = event.composedPath()[0];
    if (!(form instanceof HTMLFormElement)) return;
    tracker.finish(form);
    interest();
    if (!tracker.active) {
      activity = 'none';
      lastSignal = 0;
    }
  }
  function clear() {
    revision++;
    beacons.clear();
    notices = [];
    activity = 'none';
    gaps = {beacons:0,other:0};
    dismiss();
  }
  function leave() {
    interrupted = false;
    tracker.clear();
    beacons.watch(0);
    lastInput = lastField = null;
    lastSignal = 0;
    clear();
    inform('interest', { active: false });
    inform('resetBadge');
  }
  function stop() {
    abort.abort();
    beacons.stop();
    tracker.clear();
    clear();
    chrome.runtime.onMessage.removeListener(onMessage);
    globalThis.formCanaryRunning = false;
  }
  function snapshot() {
    let active = false;
    let expired = false;
    try {
      active = tracker.active;
      expired = tracker.expired;
    } catch { interrupt(); }
    return { version:monitorVersion, enabled:true, active, expired, interrupted, activity,
      beaconSupport:beacons.connected, host:location.hostname, notices, gaps };
  }
  async function check(message) {
    const number = revision;
    if (!tracker.watchingAt(message.at)) return {};
    if (message.type === 'opaquePing' || message.via === 'Beacon' || message.beacon) activity = 'beacon';
    else if (activity === 'none') activity = 'request';
    if (message.type === 'activity') return {};
    const sample = message.type === 'opaquePing' ? await beacons.sample(message) : message;
    if (number !== revision || abort.signal.aborted || !tracker.watchingAt(message.at)) return {};
    if (!sample || sample.type === 'gap' || sample.incomplete) {
      const key = message.type === 'opaquePing' || message.via === 'Beacon' ? 'beacons' : 'other';
      gaps[key] = Math.min(gaps[key] + 1, 999);
    }
    if (!sample?.candidates?.length) return {};
    const notice = await tracker.match(sample);
    if (!notice || number !== revision || abort.signal.aborted) return {};
    const result = FormCanary.addNotice(notices, notice);
    notices = result.items;
    if (result.announce) announce(notice);
    return { count: notices.length };
  }
  function onMessage(message, sender, respond) {
    if (sender.id !== chrome.runtime.id) return;
    switch (message.type) {
      case 'armed':
        try {
          beacons.watch(tracker.deadline);
          respond({active:tracker.active,scope:beacons.scope});
        } catch {
          interrupt();
          respond({active:false});
        }
        break;
      case 'activity':
      case 'gap':
      case 'opaquePing':
      case 'sample':
        check(message).then(respond, () => {
          interrupt();
          respond({});
        });
        return true;
      case 'snapshot': respond(snapshot()); break;
      case 'clear':
        clear();
        // Don't let a late page signal pair with a later visit to the same
        // endpoint. A fresh comparison scope keeps the current edit active.
        if (tracker.active) {
          beacons.watch(0);
          interest();
        }
        inform('resetBadge');
        respond(snapshot());
        break;
      case 'shutdown': stop(); respond({}); break;
    }
  }
  for (const event of ['input','change','submit','reset']) {
    window.addEventListener(event, handleFieldEvent, options);
  }
  window.addEventListener('pagehide', leave, options);
  chrome.runtime.onMessage.addListener(onMessage);
  globalThis.formCanaryRunning = true;
})();
