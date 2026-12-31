'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const sources = ['inspect.js','shared.js','tracker.js'].map(name =>
  fs.readFileSync(path.join(__dirname,'..','extension',name),'utf8'));
const { FormCanary, FormCanaryInspector, FormCanaryTracker } = vm.runInThisContext(
  ['(() => {', ...sources, 'return { FormCanary, FormCanaryInspector, FormCanaryTracker };', '})();'].join('\n')
);
const email = 'river+news@example.test';
const dest = 'https://events.example.test/';
const toRaw = text => ({ raw: [{ bytes: new TextEncoder().encode(text).buffer }] });
const asJson = data => toRaw(JSON.stringify(data));
async function sample(requestBody, url = dest, type = 'xmlhttprequest', timeStamp = Date.now()) {
  const decision = await FormCanaryInspector.inspect({ url, type, requestBody, timeStamp });
  return decision?.type === 'sample' ? decision : null;
}
const field = (overrides = {}) => ({ type: 'email', isConnected: true, form: {}, value: email, ...overrides });
const trackerFor = f => {
  const tracker = new FormCanaryTracker();
  tracker.edit(f);
  return tracker;
};
const signal = () => sample(asJson({ email }));

for (const [title, body, url, expected] of [
  ['nested JSON with case normalization', asJson({ user: [{ address: email.toUpperCase() }] }), dest, 'body'],
  ['browser supplied form fields', { formData: { user: ['x', email] } }, dest, 'body'],
  ['raw urlencoded input', toRaw(new URLSearchParams({ x: email }).toString()), dest, 'body'],
  ['encoded query', null, dest + '?user=' + encodeURIComponent(email), 'url'],
  ['encoded path', null, dest + 'v/' + encodeURIComponent(email) + '/check', 'url'],
  ['plain text', toRaw('contact <' + email + '>'), dest, 'body'],
  ['escaped JSON', toRaw(JSON.stringify(email).replace('@', '\\u0040')), dest, 'body'],
  ['split chunks', { raw: [...toRaw('river+').raw, ...toRaw('news@example.test').raw] }, dest, 'body'],
  ['URL takes priority over body', asJson({ email }), dest + '?a=' + encodeURIComponent(email), 'url'],
  ['other address', asJson({ email: 'other@example.test' }), dest, null],
  ['longer local part', asJson({ email: 'a' + email }), dest, null],
  ['longer domain', asJson({ email: email + '.example' }), dest, null],
  ['unrelated marker in fragment', null, dest + '#' + email, null],
  ['sensitive names', asJson({ password: email, accessToken: email, pin: email }), dest, null],
  ['sensitive form fields', { formData: { PASSWORD: [email] } }, dest, null],
  ['sensitive URL key', null, dest + '?api_key=' + encodeURIComponent(email), null],
  ['invalid UTF-8', { raw: [{bytes: new Uint8Array([255]).buffer}, ...toRaw(email).raw] }, dest, null],
  ['oversize', toRaw(' '.repeat(65537) + email), dest, null],
  ['binary body', toRaw('\0 ' + email), dest, null],
  ['file body', { raw: [{ file: 'fake' }, ...toRaw(email).raw] }, dest, null],
  ['malformed JSON', toRaw('{"bad":"'+ email + '"'), dest, null],
  ['headerless empty request', undefined, dest, null]
]) {
  test(title, async () => {
    const f = field();
    const tracker = trackerFor(f);
    const request = await sample(body, url);
    const hit = request && await tracker.match(request);
    assert.equal(hit?.part || null, expected);
  });
}

test('a match exposes only host, time, channel and position', async () => {
  const f = field();
  const tracker = trackerFor(f);
  const input = asJson({ email, password: 'fake-value' });
  const url = dest + 'sensitive-path?x=private-token';
  const a = await sample(input, url);
  const b = await sample(input, url);
  assert.notEqual(a.candidates[0].digest, b.candidates[0].digest);
  for (const str of [email, 'fake-value', 'sensitive-path', 'private-token']) assert.ok(!JSON.stringify(a).includes(str));
  const notice = await tracker.match(a);
  assert.deepEqual(notice, { part: 'body', at: a.at, via: 'Fetch / XHR', host: 'events.example.test' });
});
test('ignore password and unmarked text, disabled, detached and read-only fields without reading values', async () => {
  const tracker = new FormCanaryTracker();
  for (const opts of [{type:'password',autocomplete:'email'}, {type:'hidden'}, {type:'text'}, {readOnly:true}, {disabled:true}, {isConnected:false}]) {
    const f = Object.defineProperty(field(opts), 'value', {get() {throw Error('read unrelated field');}});
    assert.equal(tracker.edit(f), false);
  }
  assert.equal(await tracker.match(await signal()), null);
});
test('marked text fields and clearing an address', async () => {
  const f = field({ type: 'text', autocomplete: 'work email' });
  const t = trackerFor(f);
  assert.ok(await t.match(await signal()));
  f.value = '';
  assert.equal(await t.match(await signal()), null);
});
test('text inputs can identify themselves through an email label or example placeholder', async () => {
  const evidence = await signal();
  for (const marker of [
    {labels:[{textContent:'Email*'}]},
    {labels:[{textContent:' E-mail Address (Required) '}]},
    {getAttribute:k => k === 'aria-label' ? 'Your email address' : null},
    {getAttribute:k => k === 'aria-labelledby' ? 'hint' : null,
      getRootNode:() => ({getElementById:id => id === 'hint' && {textContent:'Email address'}})},
    {placeholder:'Email address'},
    {placeholder:'example@email.test'},
    {name:'user[email]'},
    {id:'contact_email_address'},
    {inputMode:'email'}
  ]) {
    const f = field({type:'text',autocomplete:'off',...marker});
    const tracker = trackerFor(f);
    assert.ok(tracker.active, JSON.stringify(marker));
    assert.ok(await tracker.match(evidence));
  }
});
test('localized email hints and newsletter field names identify text inputs without inspecting typed text', async () => {
  const evidence = await signal();
  for (const marker of [
    {placeholder:'E-mailadres'},
    {placeholder:'E‑mailadres *'},
    {labels:[{textContent:'Uw e-mailadres (verplicht)'}]},
    {getAttribute:key => key === 'aria-label' ? 'Vul je e-mailadres in' : null},
    {getAttribute:key => key === 'aria-labelledby' ? 'hint' : null,
      getRootNode:() => ({getElementById:id => id === 'hint' && {textContent:'Je e-mailadres'}})},
    {placeholder:'E-Mail-Adresse'},
    {placeholder:'Adresse e-mail'},
    {labels:[{textContent:'Correo electrónico'}]},
    {placeholder:'Indirizzo e-mail'},
    {name:'newsletter[email]'},
    {id:'Newsletter_EmailAddress'},
    {name:'nieuwsbrief[emailadres]'}
  ]) {
    const f = field({type:'text',autocomplete:'off',...marker});
    let reads = 0;
    Object.defineProperty(f, 'value', {get() {reads++; return email;}});
    const tracker = trackerFor(f);
    assert.ok(tracker.active,JSON.stringify(marker));
    assert.equal(reads,0);
    assert.ok(await tracker.match(evidence));
    assert.equal(reads,1);
  }
});

test('email hints do not enable reading unrelated fields, secrets, search or verification codes', async () => {
  const t = new FormCanaryTracker();
  for (const opts of [
    {type:'password', name:'email'}, {type:'search', placeholder:'Email'},
    {type:'hidden',name:'email'}, {labels:[{textContent:'Email verification code'}]},
    {name:'email_opt_in'}, {id:'voicemail'}, {placeholder:'Search for email'},
    {name:'password', placeholder:'Email'}, {autocomplete:'one-time-code',name:'email'},
    {autocomplete:'current-password',labels:[{textContent:'Email'}]},
    {autocomplete:'cc-number',name:'email'}, {name:'email_code',placeholder:'a@b.test'},
    {labels:[{textContent:'E-mailadres of wachtwoord'}]},
    {name:'emailadres_code'}, {name:'nieuwsbrief_opt_in'}, {name:'newsletter[email_verified]'},
    {type:'password',placeholder:'E-mailadres'}, {type:'search',placeholder:'E-mailadres'},
    {autocomplete:'one-time-code',placeholder:'E-mailadres'},
    {name:'wachtwoord',placeholder:'E-mailadres'}, {id:'verificatiecode',placeholder:'E-mailadres'},
    {placeholder:'Bevestigingscode e-mailadres'}, {id:'emailadresOptIn'},
    {name:'newsletter',placeholder:'Zoek op e-mailadres'}, {name:'user[address]'}
  ]) {
    const f = field({type:'text',...opts});
    Object.defineProperty(f, 'value', {get() {throw Error('read unrelated field');}});
    assert.equal(t.edit(f),false,JSON.stringify(opts));
  }
  assert.equal(await t.match(await signal()),null);
});
test('a formerly labelled text field is rechecked before reading a value', async () => {
  const f = field({type:'text',labels:[{textContent:'Email'}]});
  const tracker = trackerFor(f);
  assert.ok(tracker.active);
  f.labels[0].textContent = 'Phone';
  Object.defineProperty(f, 'value', {get() {throw Error('read unrelated field');}});
  assert.equal(await tracker.match(await signal()),null);
  assert.equal(tracker.active,false);
});
test('does not read a field after its type changes to password', async () => {
  const f = field();
  const t = trackerFor(f);
  f.type = 'password';
  Object.defineProperty(f, 'value', {get() {throw Error('sensitive read');}});
  assert.equal(await t.match(await signal()), null);
});
test('separate forms, submit, and next edit', async () => {
  const a = field();
  const b = field({ value:'ocean@example.test' });
  const t = trackerFor(a);
  t.edit(b);
  t.finish(a.form);
  assert.equal(await t.match(await signal()), null);
  assert.ok(await t.match(await sample(asJson({email:b.value}))));
  t.edit(a);
  assert.ok(await t.match(await signal()));
  t.clear();
  assert.equal(t.active,false);
});
test('submission during an asynchronous match suppresses the notice', async () => {
  const f = field();
  const t = trackerFor(f);
  const pending = t.match(await signal());
  t.finish(f.form);
  assert.equal(await pending, null);
});
test('a field becoming a password during comparison suppresses the pending match', async () => {
  const f = field();
  const t = trackerFor(f);
  const pending = t.match(await signal());
  f.type='password';
  Object.defineProperty(f,'value',{get(){throw Error('sensitive read');}});
  assert.equal(await pending,null);
});
test('expires at five minutes and ignores stale requests', async t => {
  t.mock.timers.enable({apis:['Date'],now:123456789});
  const f = field();
  const tracker = trackerFor(f);
  assert.equal(await tracker.match({...await signal(),at: Date.now()-1000}),null);
  t.mock.timers.tick(300001);
  assert.equal(tracker.active,false);
  assert.equal(tracker.expired,true);
  tracker.edit(f);
  assert.equal(tracker.expired,false);
  tracker.finish(f.form);
  assert.equal(tracker.active,false);
  assert.equal(tracker.expired,false);
});
test('unrelated schemes and request types are excluded', async () => {
  assert.equal(await sample(toRaw(email),dest,'main_frame'),null);
  assert.equal(await sample(toRaw(email),'file:///test'),null);
  assert.ok(!FormCanary.supported('http://insecure.example.test'));
  assert.ok(FormCanary.supported('http://127.0.0.1:3000/'));
  assert.ok(!FormCanary.supported('http://localhost.invalid/'));
});
test('duplicate notices are grouped and the list is bounded', () => {
  const notice = {host:'site.test',part:'body',via:'Beacon',at:1};
  let {items,announce} = FormCanary.addNotice([],notice);
  assert.equal(announce,true);
  ({items,announce} = FormCanary.addNotice(items,{...notice,at:2000}));
  assert.equal(announce,false);
  assert.equal(items[0].count,2);
  for (let n=0; n<30;n++) items = FormCanary.addNotice(items,{...notice,host:n+'.test',at:n+2100}).items;
  assert.equal(items.length,10);
  assert.equal(items[0].host,'29.test');
});
