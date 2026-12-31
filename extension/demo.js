'use strict';
const el = id => document.getElementById(id);
const form = el('signup');
const email = el('email');
const behavior = el('behavior');
const address = 'river@example.test';
const tracker = new FormCanaryTracker();
let revision = 0;
let alerts = [];
let pending = Promise.resolve();
let waitingForBlur = false;
let timer;

function dismiss() {
  clearTimeout(timer);
  el('toast').hidden = true;
}
function show(text) {
  FormCanaryPanel.draw(el('preview'), {
    host: 'shop.example.test', active: tracker.active, notices: alerts
  });
  el('explain').textContent = text;
  el('explain').setAttribute('data-flag', String(alerts.length > 0));
}
function clearExample() {
  revision++;
  dismiss();
  alerts = [];
  waitingForBlur = false;
  tracker.clear();
  el('submit').disabled = false;
}
function fail(ticket) {
  if (ticket === revision) show('The simulation could not run. Reopen the demo in Chrome and try again.');
}
async function simulate(mode, ticket) {
  // These are in-memory objects. The sample never includes free-form user input.
  const value = mode === 'different' ? 'ocean@example.test' : address;
  const payload = mode === 'blur' ? {contact:{address:value},source:'blur'} : {email:value};
  const sample = await FormCanaryInspector.inspect({
    url: mode === 'submit' ? 'https://shop.example.test/signup' : 'https://metrics.example.test/collect',
    requestBody: { raw: [{ bytes: new TextEncoder().encode(JSON.stringify(payload)).buffer }] },
    type: mode === 'blur' ? 'ping' : 'xmlhttprequest', method:'POST', timeStamp: Date.now()
  });
  if (ticket !== revision) return;
  const match = await tracker.match(sample);
  if (ticket !== revision) return;
  if (match) {
    alerts = FormCanary.addNotice([], match).items;
    el('toast').hidden = false;
    timer = setTimeout(dismiss, 12000);
    show('Alert triggered before submission. Choose “Wait until I submit” to compare.');
  } else if (mode === 'submit') {
    show(alerts.length
      ? 'Signup complete. The alert is from the earlier request. Submission added no new alert.'
      : 'Signup complete. No alert because the request came after submission.');
  } else if (mode === 'different') {
    show('No alert. The simulated request contained a different address.');
  } else {
    show('No match detected. Select Start over and try the sample again.');
  }
}
function edit() {
  clearExample();
  const ticket = revision;
  pending = Promise.resolve();
  if (email.value !== address) {
    show(address.startsWith(email.value) ? 'Waiting for the sample email.' : 'Only the sample address works here. Enter river@example.test.');
    return;
  }
  tracker.edit(email);
  if (behavior.value === 'blur') {
    waitingForBlur = true;
    show('No request yet. Click outside the email field or press Tab to simulate a beacon.');
    return;
  }
  if (behavior.value === 'submit') {
    show('No request yet. Click Submit signup to see a normal submission.');
    return;
  }
  show('Checking the simulated request…');
  pending = simulate(behavior.value, ticket).catch(() => fail(ticket));
}
email.addEventListener('input', edit);
email.addEventListener('blur', () => {
  if (!waitingForBlur || email.value !== address) return;
  waitingForBlur = false;
  const ticket = revision;
  pending = simulate('blur', ticket).catch(() => fail(ticket));
});
behavior.addEventListener('change', () => {
  edit();
  if (waitingForBlur) email.focus();
});
el('dismiss').addEventListener('click', dismiss);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (email.value !== address) {
    edit();
    email.focus();
    return;
  }
  const ticket = revision;
  waitingForBlur = false;
  el('submit').disabled = true;
  await pending;
  if (ticket !== revision) return;
  tracker.finish(form);
  await simulate('submit', ticket).catch(() => fail(ticket));
});
form.addEventListener('reset', () => {
  clearExample();
  show('Waiting for the sample email.');
});

// This checks the real service worker when opened inside the extension. It
// sends a fixed message with no form values and requests no new permissions.
async function checkExtension() {
  const label = el('connection');
  if (!globalThis.chrome?.runtime?.id) {
    label.textContent = 'Standalone preview. Open the demo from FormCanary to check the extension’s status.';
    return;
  }
  try {
    const result = await chrome.runtime.sendMessage({ type: 'demoStatus' });
    if (!result || typeof result.listening !== 'boolean') throw new Error();
    label.textContent = result.listening
      ? 'The installed extension’s request listener is on. Use the steps below to test it.'
      : 'The request listener is off. Turn on alerts in the FormCanary popup to test it.';
  } catch {
    label.textContent = 'Could not reach FormCanary. Reload the extension and reopen this demo.';
  }
}
show('Waiting for the sample email.');
checkExtension();
globalThis.addEventListener?.('focus', checkExtension);
