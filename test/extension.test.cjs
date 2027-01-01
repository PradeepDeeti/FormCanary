'use strict';
// Execute the shipping worker and isolated page scripts in separate VM contexts.
// These mocks exercise message routing. They do not replace an installed-browser run.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', 'extension');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const version = JSON.parse(read('manifest.json')).version;
const email = 'tide+offers@example.test';

class Channel {
  listeners = new Set();
  addListener = f => this.listeners.add(f);
  removeListener = f => this.listeners.delete(f);
  emit(...args) { for (const f of this.listeners) f(...args); }
  async send(msg, from) {
    const receiver = [...this.listeners][0];
    if (!receiver) throw new Error('No receiver');
    return new Promise(resolve => {
      const wait = receiver(structuredClone(msg), from, data => resolve(structuredClone(data)));
      if (!wait) resolve();
    });
  }
}

class Element {
  constructor() {
    this.children = [];
    this.style = {};
  }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(key, cb) { this[key] = cb; }
  remove() { this.removed = true; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  attachShadow() { this.root = new Element(); return this.root; }
}

function context(globals) {
  const box = vm.createContext({
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto, AbortController, isSecureContext: true,
    clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(), ...globals
  });
  box.importScripts = (...names) => {
    for (const name of names) vm.runInContext(read(name), box, { filename: name });
  };
  return box;
}
function build({ beacon = false, mainFirst = false } = {}) {
  const id = 'abcdefghijklmnopqrstuvwxyzaaaaaa';
  const getURL = name => 'chrome-extension://' + id + '/' + name;
  const log = [];
  const page = new Channel();
  const fromTab = { id, tab:{ id:11 }, url:'https://shop.example.test/register', documentId:'doc-one', frameId:0 };
  const fromPopup = { id, url:getURL('popup.html') };
  const fromWorker = { id, url:getURL('worker.js') };
  let granted = false;
  let premature = 0;
  let attempts = 0;
  let scripts = [];
  let badge = '';
  const pending = new Set();
  let worker;
  let chrome;
  const ready = () => chrome.runtime.onMessage.send({ type: 'sync' }, fromPopup);
  function start() {
    // Chrome rejects registration when the extension has no effective or
    // withheld host access. Optional hosts alone do not satisfy this check.
    const before = new Channel();
    const add = before.addListener;
    before.addListener = (listener, filter, extra) => {
      attempts++;
      if (!granted) { premature++; return; }
      assert.deepEqual([...filter.urls], ['https://*/*','http://*/*']);
      assert.deepEqual([...extra], ['requestBody']);
      add(listener);
    };
    before.hasListener = fn => before.listeners.has(fn);
    chrome = {
      runtime:{ id, getURL, onMessage:new Channel() },
      permissions:{ contains:async () => granted, onAdded:new Channel(), onRemoved:new Channel() },
      webRequest:{onBeforeRequest:before},
      scripting:{
        getRegisteredContentScripts:async () => structuredClone(scripts),
        registerContentScripts:async data => { scripts.push(...structuredClone(data)); },
        updateContentScripts:async data => {
          scripts = scripts.map(old => structuredClone(data.find(script => script.id === old.id) || old));
        },
        unregisterContentScripts:async () => { scripts = []; }
      },
      tabs:{
        onUpdated:new Channel(), onRemoved:new Channel(), query:async () => [fromTab.tab],
        sendMessage:async (tabId, msg, opts) => {
          log.push({ tabId, ...opts, ...msg });
          if (tabId !== fromTab.tab.id || (opts.documentId && opts.documentId !== fromTab.documentId)) {
            throw new Error('Wrong document');
          }
          return page.send(msg, fromWorker);
        }
      },
      action:{ setBadgeBackgroundColor:async () => {}, setBadgeText:async data => { badge = data.text; } }
    };
    worker = context({ chrome });
    worker.importScripts('worker.js');
    const inspect = worker.inspect;
    worker.inspect = details => {
      const job = inspect(details);
      pending.add(job);
      job.then(() => pending.delete(job),() => pending.delete(job));
      return job;
    };
    return ready();
  }

  const events = new Map();
  class Form {}
  class Input {}
  const form = new Form();
  const field = Object.assign(new Input(), { isConnected:true, type:'email', value:email, form });
  const document = { createElement:() => new Element(), documentElement:new Element(),
    readyState:beacon ? 'loading' : 'complete', baseURI:fromTab.url };
  const window = new EventTarget();
  const listen = window.addEventListener.bind(window);
  window.addEventListener = (type, handler, options) => {
    if (['input','change','reset','submit','pagehide'].includes(type)) {
      events.set(type,handler);
      options.signal.addEventListener('abort',() => events.delete(type));
    } else listen(type,handler,options);
  };
  window.top = window;
  const calls = [];
  class Navigator {
    sendBeacon(url,body) {
      if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation');
      calls.push({url,body});
      return this.queued;
    }
  }
  const native = Navigator.prototype.sendBeacon;
  const navigator = Object.assign(new Navigator(), {queued:true});
  const main = context({ window, document, Navigator, navigator, Blob, File, MessageChannel, MessageEvent });
  const isolated = context({
    window, document, Event, MessageEvent, ArrayBuffer, location:new URL(fromTab.url), HTMLInputElement:Input, HTMLFormElement:Form,
    chrome:{ runtime:{ id, onMessage:page, sendMessage:async msg => {
      log.push(msg);
      return chrome.runtime.onMessage.send(msg, fromTab);
    } } }
  });
  return {
    start, log, events, document, field, form, isolated, main, navigator, native, calls,
    get chrome() { return chrome; },
    get registered() { return scripts.length; },
    get scripts() { return scripts; },
    get requestListeners() { return chrome.webRequest.onBeforeRequest.listeners.size; },
    get premature() { return premature; },
    get attempts() { return attempts; },
    sync:ready,
    demoStatus:(url='demo.html#live') => chrome.runtime.onMessage.send({ type:'demoStatus' },{ id,url:getURL(url) }),
    failPermissionCheck() {
      chrome.permissions.contains = async () => { throw Error('Permission lookup unavailable'); };
      return ready();
    },
    get badge() { return badge; },
    async setAccess(allowed) {
      granted = allowed;
      (allowed ? chrome.permissions.onAdded : chrome.permissions.onRemoved).emit();
      const status = await ready();
      if (allowed && scripts.length) {
        const order = mainFirst ? ['MAIN','ISOLATED'] : ['ISOLATED','MAIN'];
        for (const world of order) {
          const script = scripts.find(item => item.world === world);
          if (script) (world === 'MAIN' ? main : isolated).importScripts(...script.js);
        }
        if (beacon) {
          document.readyState = 'interactive';
          window.dispatchEvent(new Event('DOMContentLoaded'));
        }
      }
      return status.enabled;
    },
    event(type, target = field, trusted = true) {
      events.get(type)?.({ type, isTrusted:trusted, composedPath:() => [target] });
    },
    snapshot:() => page.send({ type:'snapshot' },fromPopup),
    clear:() => page.send({ type:'clear' },fromPopup),
    async request(overrides = {}) {
      const details = {
        tabId:11, frameId:0, documentId:'doc-one', documentLifecycle:'active', initiator:'https://shop.example.test',
        type:'xmlhttprequest', url:'https://metrics.example.test/a-private-path?trace=secret',
        requestBody:{raw:[{ bytes: new TextEncoder().encode(JSON.stringify({email})).buffer }]},
        timeStamp:Date.now(), ...overrides
      };
      chrome.webRequest.onBeforeRequest.emit(details);
      // Drain async work triggered by the non-blocking listener.
      await Promise.all([...pending]);
    }
  };
}

test('fresh install never registers webRequest until host grant, revokes it and restores one listener', async () => {
  const x = build();
  await x.start();
  await x.sync();
  await x.setAccess(false);
  assert.equal(x.premature,0,'attempted webRequest registration without host permissions');
  assert.equal(x.attempts,0);
  assert.equal(x.requestListeners,0);
  await x.setAccess(true);
  await x.sync();
  assert.equal(x.attempts,1);
  assert.equal(x.requestListeners,1);
  await x.setAccess(false);
  assert.equal(x.requestListeners,0);
  await x.setAccess(true);
  assert.equal(x.requestListeners,1);
  assert.equal(x.attempts,2);
  await x.start();
  assert.equal(x.requestListeners,1);
  assert.equal(x.premature,0);
});

test('permission lookup failure detaches an active listener and leaves monitoring off', async () => {
  const x = await enabled();
  assert.equal(x.requestListeners,1);
  assert.equal((await x.failPermissionCheck()).enabled,false);
  assert.equal(x.requestListeners,0);
  await x.request();
  assert.equal(x.badge,'');
});

test('a previously granted install upgrades old script registrations without duplicating listeners', async () => {
  const x = await enabled();
  x.scripts.splice(1);
  x.scripts[0].js = ['shared.js','tracker.js','monitor.js'];
  await x.sync();
  await x.sync();
  assert.equal(x.registered,2);
  assert.deepEqual([...x.scripts.find(item => item.world === 'ISOLATED').js], ['monitor.js']);
  assert.deepEqual([...x.scripts.find(item => item.world === 'MAIN').js], ['beacon.js']);
  // The intermediate version registered both scripts, but handed off the
  // matcher through a temporary global between separately injected files.
  x.scripts.find(item => item.world === 'ISOLATED').js =
    ['inspect.js','shared.js','tracker.js','bridge.js','monitor.js'];
  x.scripts.find(item => item.world === 'MAIN').js = ['inspect.js','beacon.js'];
  await x.start();
  assert.equal(x.registered,2);
  assert.deepEqual([...x.scripts.find(item => item.world === 'ISOLATED').js], ['monitor.js']);
  assert.deepEqual([...x.scripts.find(item => item.world === 'MAIN').js], ['beacon.js']);
  assert.equal(x.requestListeners,1);
  await x.setAccess(false);
  assert.equal(x.requestListeners,0);
  assert.equal(x.registered,0);
});

test('split incognito worker handles concurrent script registration and peer unregistration', async () => {
  const x = build();
  await x.start();
  const originalRegister = x.chrome.scripting.registerContentScripts;
  x.chrome.scripting.registerContentScripts = async data => {
    await originalRegister(data);
    throw new Error("Duplicate script ID 'formcanary-monitor'");
  };
  assert.equal(await x.setAccess(true), true);
  assert.equal(x.requestListeners, 1);
  assert.equal(x.registered, 2);
  x.event('input');
  await x.request();
  assert.equal(x.badge, '1');
  // Peer worker already unregistered the shared scripts before this worker handles onRemoved.
  x.scripts.length = 0;
  assert.equal(await x.setAccess(false), false);
  assert.equal(x.requestListeners, 0);
  assert.equal(x.badge, '');
  assert.ok(x.log.some(entry => entry.type === 'shutdown'));
});

async function enabled(options) {
  const x = build(options);
  assert.equal((await x.start()).enabled,false);
  assert.equal(x.registered,0);
  assert.equal(await x.setAccess(true),true);
  assert.equal(x.registered,2);
  assert.ok(x.scripts.every(item => !item.allFrames && item.runAt === 'document_start'));
  assert.deepEqual([...x.scripts.find(item => item.world === 'ISOLATED').js],['monitor.js']);
  assert.deepEqual([...x.scripts.find(item => item.world === 'MAIN').js],['beacon.js']);
  return x;
}

test('opt-in → early request → matching toast, badge, redacted snapshot → clear → revoke', async () => {
  const x = await enabled();
  x.event('input');
  await x.request();
  const result = await x.snapshot();
  assert.equal(result.host,'shop.example.test');
  assert.equal(result.notices[0].host,'metrics.example.test');
  assert.equal(result.notices[0].part,'body');
  assert.equal(x.badge,'1');
  assert.equal(x.document.documentElement.children.length,1);
  await x.request();
  assert.equal((await x.snapshot()).notices[0].count,2);
  assert.equal(x.document.documentElement.children.length,1);
  const messages = JSON.stringify([x.log,result,x.document.documentElement]);
  for (const text of [email,'a-private-path','trace=secret']) assert.ok(!messages.includes(text), text);
  await x.clear();
  assert.equal(x.badge,'');
  assert.equal((await x.snapshot()).notices.length,0);
  assert.equal(await x.setAccess(false),false);
  assert.equal(x.registered,0);
  assert.equal(x.events.size,0);
  assert.equal(x.isolated.formCanaryRunning,false);
  await x.request();
  assert.equal(x.badge,'');
  await x.setAccess(true);
  assert.equal((await x.snapshot()).active,false);
});

test('submitted or reset forms, synthetic input and unedited fields stay quiet', async () => {
  const x = await enabled();
  await x.request();
  x.event('input',x.field,false);
  await x.request();
  for (const type of ['submit','reset']) {
    x.event('input');
    x.event(type,x.form);
    await x.request();
  }
  assert.equal((await x.snapshot()).notices.length,0);
  assert.equal(x.log.filter(m => m.type === 'sample').length,0);
});

const pingURL = 'https://collector.invalid/fsub';
const ping = { url:pingURL, type:'ping', method:'POST', requestBody:undefined };
const pingJSON = address => JSON.stringify({sid:'demo-session',vid:'demo-visitor',dedupe_key:'demo-key',
  email:address,source:'blur',url:'https://shop.example.test/register'});
const pingBlob = address => new Blob([pingJSON(address)], {type:'application/json'});
const waitForPort = () => new Promise(resolve => setTimeout(resolve,30));
function editLabelled(x) {
  Object.assign(x.field, {type:'text',autocomplete:'off',id:'input_42_3',name:'input_3',
    labels:[{textContent:'Email*'}]});
  x.event('input');
}
test('an incomplete old global cannot break a text field or its click-away JSON beacon', async t => {
  const x = build({beacon:true});
  await x.start();
  t.after(() => x.setAccess(false));
  // Recreate the broken handoff. The old tracker captured an undefined
  // normalize() from this object and threw while checking the placeholder.
  const stale = Object.freeze({ttl:300000});
  const key = Symbol.for('formcanary.inspector.v1');
  for (const world of [x.isolated,x.main]) {
    world.FormCanary = stale;
    world[key] = stale;
  }
  await x.setAccess(true);
  x.isolated.importScripts('monitor.js'); // popup injection racing registration
  Object.assign(x.field, {type:'text', id:'input_45_2', name:'input_2',
    placeholder:'example@email.test', labels:[{textContent:'Email*'}]});
  x.event('input');
  const before = await x.snapshot();
  assert.equal(before.version,version);
  assert.equal(before.active,true);
  assert.equal(before.beaconSupport,true);
  assert.equal(x.log.filter(m => m.type === 'interest').length,1);
  await waitForPort();
  x.event('change');
  assert.equal(x.badge,'');
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  await x.request(ping);
  const after = await x.snapshot();
  assert.equal(after.notices.length,1);
  assert.equal(after.notices[0].via,'Beacon');
  assert.equal(after.notices[0].host,'collector.invalid');
  assert.equal(after.notices[0].count,1);
  assert.equal(x.badge,'1');
  assert.equal(x.document.documentElement.children.length,1);
  for (const world of [x.isolated,x.main]) {
    assert.equal(world.FormCanary,stale);
    assert.equal(world[key],stale);
    assert.equal(world.FormCanaryInspector,undefined);
    assert.equal(world.FormCanaryTracker,undefined);
  }
});

test('an edit error produces a redacted warning and the next valid edit restarts monitoring', async () => {
  const x = await enabled();
  Object.assign(x.field, {type:'text',id:'input_4_5',name:'input_5',labels:[{textContent:'Email*'}]});
  Object.defineProperty(x.field,'placeholder',{configurable:true,get() { throw Error('sensitive '+email); }});
  x.event('input');
  const state = await x.snapshot();
  assert.equal(state.interrupted,true);
  assert.equal(state.active,false);
  assert.equal(x.badge,'');
  assert.doesNotMatch(JSON.stringify([state,x.log]),/sensitive|@example/);
  await x.request();
  assert.equal(x.badge,'');
  delete x.field.placeholder;
  x.event('input');
  assert.equal((await x.snapshot()).interrupted,false);
  await x.request();
  assert.equal(x.badge,'1');
});

test('a comparison failure preserves previous notices without leaking error text', async () => {
  const x = await enabled();
  x.event('input');
  await x.request();
  Object.defineProperty(x.field,'value',{get() { throw Error('private '+email); }});
  await x.request();
  const state = await x.snapshot();
  assert.equal(state.interrupted,true);
  assert.equal(state.active,false);
  assert.equal(state.notices.length,1);
  assert.equal(state.notices[0].count,1);
  assert.equal(x.badge,'1');
  assert.doesNotMatch(JSON.stringify([state,x.log]),/private|@example/);
});

test('a Dutch newsletter field stays quiet on exit and reports the matching JSON beacon only once', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  Object.assign(x.field, {type:'text',id:'input-42',name:'contact_5',autocomplete:'off',
    placeholder:'E-mailadres',labels:[]});
  x.event('input');
  const watching = await x.snapshot();
  assert.equal(watching.active,true);
  assert.equal(watching.activity,'none');
  await waitForPort();
  x.event('change');
  x.event('blur');
  await x.request({...ping,method:'OPTIONS'});
  assert.equal((await x.snapshot()).activity,'none');
  assert.equal(x.badge,'');
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  await x.request(ping);
  const matched = await x.snapshot();
  assert.equal(matched.activity,'beacon');
  assert.equal(matched.notices.length,1);
  assert.equal(matched.notices[0].correlated,true);
  assert.equal(matched.notices[0].via,'Beacon');
  assert.equal(x.badge,'1');
  assert.equal(x.document.documentElement.children.length,1);
  assert.ok(!JSON.stringify([x.log,matched]).includes(email));
});

test('traffic without an email exposes only a bounded activity signal during a watch', async () => {
  const x = await enabled();
  const request = {url:'https://unmatched.invalid/private?value=private-data',type:'xmlhttprequest',
    method:'POST',requestBody:{raw:[{bytes:new TextEncoder().encode('{"value":"private-data"}').buffer}]}};
  const signals = () => x.log.filter(msg => msg.type === 'activity');
  await x.request(request);
  assert.equal(signals().length,0);
  x.event('input');
  assert.equal((await x.snapshot()).activity,'none');
  await x.request({...request,frameId:1});
  assert.equal(signals().length,0);
  for (let i=0;i<10;i++) await x.request(request);
  assert.equal((await x.snapshot()).activity,'request');
  assert.equal(signals().length,1);
  for (let i=0;i<10;i++) await x.request({...request,type:'ping'});
  await x.request(request);
  assert.equal(signals().length,2);
  const snapshot = await x.snapshot();
  assert.equal(snapshot.activity,'beacon');
  assert.equal(snapshot.notices.length,0);
  assert.deepEqual(snapshot.gaps,{beacons:0,other:0});
  assert.equal(x.badge,'');
  assert.doesNotMatch(JSON.stringify([signals(),snapshot]),/unmatched|private-data|@example/);
  assert.equal((await x.clear()).activity,'none');
  await x.request(request);
  assert.equal((await x.snapshot()).activity,'request');
  x.event('submit', x.form);
  await x.request({...request,type:'ping'});
  assert.equal((await x.snapshot()).activity,'none');
  assert.equal(signals().length,3);
});

test('leaving a labelled field alone is quiet, a matching JSON POST ping on blur alerts', async () => {
  const x = await enabled();
  editLabelled(x);
  x.event('change');
  x.event('blur');
  assert.equal((await x.snapshot()).active,true);
  assert.equal(x.badge,'');
  await x.request({...ping,method:'OPTIONS'});
  assert.equal(x.badge,'');
  await x.request({...ping, requestBody:{raw:[{bytes:new TextEncoder().encode(pingJSON(email)).buffer}]}});
  const snap = await x.snapshot();
  assert.equal(snap.notices.length,1);
  assert.equal(snap.notices[0].via,'Beacon');
  assert.equal(snap.notices[0].host,'collector.invalid');
  assert.equal(snap.notices[0].part,'body');
  assert.equal(x.badge,'1');
});

test('incomplete requests are counted only on an edited page and never reported as an email match', async () => {
  const x = await enabled();
  await x.request(ping);
  assert.deepEqual((await x.snapshot()).gaps,{beacons:0,other:0});
  x.event('change',x.field,false);
  assert.equal((await x.snapshot()).active,false);
  x.event('change');
  assert.equal((await x.snapshot()).active,true);
  await x.request({...ping,timeStamp:Date.now()-1000});
  await x.request({...ping,method:'OPTIONS'});
  await x.request({...ping,method:'GET'});
  assert.deepEqual((await x.snapshot()).gaps,{beacons:0,other:0});
  await x.request(ping);
  await x.request({...ping,type:'xmlhttprequest',requestBody:{error:'unknown'}});
  await x.request({...ping,type:'xmlhttprequest',requestBody:{raw:[{file:'sensitive-filename'}]}});
  const result = await x.snapshot();
  assert.deepEqual(result.gaps,{beacons:1,other:2});
  assert.equal(result.notices.length,0);
  assert.equal(x.badge,'');
  assert.equal(x.document.documentElement.children.length,0);
  assert.ok(!JSON.stringify(result).includes('collector.invalid'));
  assert.ok(!JSON.stringify(x.log).includes('sensitive-filename'));
  await x.clear();
  x.event('submit',x.form);
  await x.request(ping);
  assert.deepEqual((await x.snapshot()).gaps,{beacons:0,other:0});
});

test('a change after the same edit never rearms a submitted field', async () => {
  const x = await enabled();
  x.event('input');
  x.event('submit',x.form);
  x.event('change');
  await x.request();
  assert.equal((await x.snapshot()).active,false);
  assert.equal(x.badge,'');
});

test('the same matcher checks nested JSON, text, and form beacons without vendor-specific keys', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await waitForPort();
  const url = new URL('https://another.invalid/a/different/endpoint');
  for (const [type,text] of [
    ['application/json',JSON.stringify({user:[{destination:email.toUpperCase()}]})],
    ['text/plain;charset=utf-8','contact <'+email+'>'],
    ['application/x-www-form-urlencoded',new URLSearchParams({subscriber:email}).toString()]
  ]) {
    x.navigator.sendBeacon(url,new Blob([text],{type}));
    await x.request({...ping,url:url.href});
  }
  const state = await x.snapshot();
  assert.deepEqual(state.gaps,{beacons:0,other:0});
  assert.equal(state.notices.length,1);
  assert.equal(state.notices[0].count,3);
  assert.equal(state.notices[0].correlated,true);
  assert.equal(state.notices[0].host,url.hostname);
  assert.ok(!JSON.stringify([x.log,state]).includes(email));
});

for (const mainFirst of [true,false]) {
  test('JSON Blob pairs with a bodyless ping in either order, MAIN first = '+mainFirst, async t => {
    const x = await enabled({beacon:true,mainFirst});
    t.after(() => x.setAccess(false));
    assert.equal((await x.snapshot()).beaconSupport,true);
    editLabelled(x);
    await waitForPort();
    const blob = pingBlob(email);
    const send = () => assert.equal(x.navigator.sendBeacon(pingURL,blob),true);
    if (mainFirst) send();
    const queued = mainFirst ? null : x.request({...ping,requestBody:{raw:[]}});
    await waitForPort();
    assert.equal(x.badge,'','neither source on its own can alert');
    if (!mainFirst) send();
    await (queued || x.request(ping));
    const snap = await x.snapshot();
    assert.equal(x.calls.length,1);
    assert.equal(x.calls[0].body,blob);
    assert.equal(x.calls[0].url,pingURL);
    assert.equal(x.badge,'1');
    assert.equal(snap.notices[0].host,'collector.invalid');
    assert.equal(snap.notices[0].part,'body');
    assert.equal(snap.notices[0].via,'Beacon');
    assert.equal(snap.notices[0].count,1);
    const state = JSON.stringify([x.log,snap,x.document.documentElement]);
    for (const value of [email,'demo-session','demo-key','demo-visitor','/fsub']) assert.ok(!state.includes(value));
  });
}

test('missing body needs the same address, observed host, time, document, and an active edit', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await waitForPort();
  x.navigator.sendBeacon(pingURL,pingBlob('different@example.test'));
  await x.request(ping);
  assert.equal(x.badge,'');
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  await waitForPort();
  await assert.rejects(x.request({...ping,documentId:'another'}), /Wrong document/);
  await x.request({...ping,frameId:1});
  const wrong = x.request({...ping,url:'https://unrelated.invalid/fsub'});
  const late = x.request({...ping,timeStamp:Date.now()+3000});
  await waitForPort();
  assert.equal(x.badge,'');
  await x.clear();
  await Promise.all([wrong,late]);
  x.event('submit',x.form);
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  await x.request(ping);
  assert.equal(x.badge,'');
  assert.equal((await x.snapshot()).notices.length,0);
});

test('a second ping to the same host cannot claim evidence for another path or query', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await waitForPort();
  const url = 'https://collector.invalid/check/address?trace=sample-private';
  x.navigator.sendBeacon(url+'#client',pingBlob(email));
  await waitForPort();
  const wrongPath = x.request({...ping,url:'https://collector.invalid/metrics?trace=sample-private'});
  const wrongQuery = x.request({...ping,url:'https://collector.invalid/check/address?trace=elsewhere'});
  await waitForPort();
  assert.equal(x.badge,'','a shared hostname is insufficient');
  const correct = x.request({...ping,url});
  await until(() => x.badge === '1');
  const snap = await x.snapshot();
  assert.equal(snap.notices.length,1);
  assert.equal(snap.notices[0].count,1);
  const exposed = JSON.stringify([x.log,snap,x.document.documentElement]);
  for (const raw of ['sample-private','/check/address','elsewhere',email]) assert.ok(!exposed.includes(raw));
  await x.clear();
  await Promise.all([wrongPath,wrongQuery,correct]);
});

test('an opaque beacon still pairs after a worker restart and page exit cancels stale evidence', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await waitForPort();
  await x.start();
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  await x.request(ping);
  assert.equal(x.badge,'1');
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  x.event('pagehide');
  editLabelled(x);
  await waitForPort();
  const other = x.request(ping);
  await waitForPort();
  assert.equal(x.badge,'');
  x.event('reset',x.form);
  await other;
});

test('revoking site access cancels a pending ping and restores the page method', async () => {
  const x = await enabled({beacon:true});
  editLabelled(x);
  const job = x.request(ping);
  await until(() => x.log.some(item => item.type === 'opaquePing'));
  await x.setAccess(false);
  await job;
  await until(() => x.navigator.sendBeacon === x.native);
  assert.equal(x.registered,0);
  assert.equal(x.requestListeners,0);
  assert.equal(x.events.size,0);
  assert.equal(x.badge,'');
  assert.equal(x.document.documentElement.children.length,0);
});

test('an unpaired ping expires with an incomplete check, clearing keeps the edit active', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await x.request(ping);
  const snap = await x.snapshot();
  assert.equal(snap.gaps.beacons,1);
  assert.equal(snap.notices.length,0);
  assert.equal(x.badge,'');
  const cleared = await x.clear();
  assert.equal(cleared.active,true);
  assert.equal(cleared.gaps.beacons,0);
  await waitForPort();
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  await x.request(ping);
  assert.equal(x.badge,'1');
  const keys = x.log.filter(message => message.type === 'interest' && message.active).map(message => message.scope);
  assert.notEqual(keys[0],keys.at(-1));
});

test('a visible Blob body counts once, the original API and revocation are preserved', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await waitForPort();
  assert.throws(() => x.navigator.sendBeacon.call({},pingURL,pingBlob(email)),TypeError);
  x.navigator.queued = false;
  assert.equal(x.navigator.sendBeacon(pingURL,pingBlob(email)),false);
  x.navigator.queued = true;
  const blob = pingBlob(email);
  assert.equal(x.navigator.sendBeacon(pingURL,blob),true);
  await x.request({...ping,requestBody:{raw:[{bytes:await blob.arrayBuffer()}]}});
  await waitForPort();
  assert.equal((await x.snapshot()).notices[0].count,1);
  await x.setAccess(false);
  await until(() => x.navigator.sendBeacon === x.native);
  assert.equal(x.registered,0);
  assert.equal(x.badge,'');
});

test('non-JSON, files, oversized, rejected and sensitive beacons cannot create matching evidence', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  editLabelled(x);
  await waitForPort();
  x.navigator.queued = false;
  x.navigator.sendBeacon(pingURL,pingBlob(email));
  x.navigator.queued = true;
  for (const body of [
    new Blob([pingJSON(email)],{type:'application/octet-stream'}),
    new File([pingJSON(email)],'file.json',{type:'application/json'}),
    new Blob([pingJSON(email),' '.repeat(65536)]),
    new Blob(['not json']), new Blob([JSON.stringify({password:email})]), pingJSON(email)
  ]) x.navigator.sendBeacon(pingURL,body);
  await waitForPort();
  const pending = x.request(ping);
  await waitForPort();
  assert.equal(x.badge,'');
  x.event('reset',x.form);
  await pending;
  assert.equal(x.badge,'');
});
test('document targeting, worker restart and frame boundaries', async () => {
  const x = await enabled();
  x.event('input');
  await x.start();
  await x.request({frameId:1});
  await x.request({tabId:-1});
  await x.request({documentLifecycle:'prerender'});
  await x.request({documentId:undefined});
  assert.equal((await x.snapshot()).notices.length,0);
  await x.request({type:'image',url:'https://shop.example.test/pixel?id='+encodeURIComponent(email),requestBody:null});
  const sample = x.log.find(m => m.type === 'sample');
  assert.equal(sample.documentId,'doc-one');
  assert.equal(sample.tabId,11);
  assert.equal((await x.snapshot()).notices[0].via,'Image');
  assert.equal((await x.snapshot()).notices[0].part,'url');
  x.event('pagehide');
  assert.equal(x.badge,'');
  assert.equal((await x.snapshot()).notices.length,0);
  assert.equal((await x.snapshot()).active,false);
});
test('late operations from closed documents are harmless at listener boundary', async () => {
  const x = await enabled();
  x.event('input');
  await x.request({ type:'ping' });
  assert.equal((await x.snapshot()).notices[0].via,'Beacon');
  await x.setAccess(false);
  assert.equal(x.badge,'');
  assert.equal(x.document.documentElement.children[0].removed,true);
});
test('no static site grants or persistent storage permissions', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.manifest_version,3);
  assert.deepEqual(manifest.permissions.sort(),['scripting','webRequest']);
  assert.equal(manifest.host_permissions,undefined);
  assert.equal(manifest.content_scripts,undefined);
  assert.equal(manifest.incognito,'split');
  assert.match(manifest.content_security_policy.extension_pages,/connect-src 'none'/);
  for (const name of [manifest.background.service_worker,manifest.action.default_popup,...Object.values(manifest.icons)]) {
    assert.ok(fs.existsSync(path.join(root,name)));
  }
});

function documentFor(name) {
  const html = read(name);
  const elements = new Map();
  for (const [,id] of html.matchAll(/\bid="([^"]+)"/g)) elements.set(id, new Element());
  const document = {
    getElementById:id => elements.get(id),
    createDocumentFragment:() => new Element(),
    createElement:() => new Element()
  };
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(([,src]) => src);
  return { document, scripts, el: document.getElementById };
}
test('popup distinguishes an inactive, active, expired and incomplete check from an actual match', async () => {
  const {document,el} = documentFor('popup.html');
  const page = context({document});
  page.importScripts('panel.js');
  function draw(data) {
    page.FormCanaryPanel.draw(el('current'),{host:'shop.example.test',...data},() => {});
    return JSON.stringify(el('current'));
  }
  assert.match(draw({active:false}),/Waiting for an email field/);
  assert.match(draw({active:true}),/Watching an email field/);
  assert.match(draw({active:true,activity:'none'}),/No supported requests seen yet/);
  assert.match(draw({active:true,activity:'request'}),/No beacon or matching email seen yet/);
  const seen = draw({active:true,activity:'beacon'});
  assert.match(seen,/Chrome reported a beacon/);
  assert.doesNotMatch(seen,/Early email match/);
  assert.match(draw({active:false,expired:true}),/Email check expired/);
  assert.match(draw({active:true,beaconSupport:false}),/Reload this page/);
  const interrupted = draw({interrupted:true});
  assert.match(interrupted,/Email check interrupted/);
  assert.doesNotMatch(interrupted,/Waiting for an email field|Watching an email field|Early email match/);
  const incomplete = draw({active:true,gaps:{beacons:1,other:2}});
  assert.match(incomplete,/1 beacon and 2 other requests/);
  assert.doesNotMatch(incomplete,/Early email match/);
  const alert = draw({interrupted:true,notices:[{host:'collector.invalid',at:Date.now(),
    count:1,part:'body',via:'Beacon',correlated:true}]});
  assert.match(alert,/Early email match/);
  assert.match(alert,/Email check interrupted/);
  assert.match(alert,/Body via page script/);
});

async function until(predicate) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now()-start>1200) throw Error('Did not observe expected state');
    await new Promise(resolve => setTimeout(resolve,5));
  }
}
function demoPage(chrome) {
  const { document, scripts, el } = documentFor('demo.html');
  Object.assign(el('email'), { value:'', type:'email', form:el('signup'), isConnected:true, focus(){} });
  el('behavior').value = 'early';
  const demo = context({ document, chrome });
  demo.importScripts(...scripts);
  return { el, output:() => JSON.stringify(el('preview')), submit:() => el('signup').submit({preventDefault(){}}) };
}
test('interactive sample signup shows a dismissible pre-submit alert and clears on reset', async () => {
  const {el,output,submit} = demoPage();
  assert.match(el('connection').textContent,/Standalone preview/);
  assert.ok(output().includes('Waiting for an email field'));
  el('email').value = 'river@example.test';
  el('email').input();
  assert.equal(el('email').value,'river@example.test');
  await until(() => output().includes('Early email match'));
  assert.ok(output().includes('metrics.example.test'));
  assert.ok(!output().includes('river@example.test'));
  assert.equal(el('toast').hidden,false);
  el('dismiss').click();
  assert.equal(el('toast').hidden,true);
  await submit();
  assert.match(el('explain').textContent,/earlier request/);
  el('signup').reset();
  assert.ok(!output().includes('metrics.example.test'));
  assert.equal(el('submit').disabled,false);
});
test('normal signup waits for submit and the other-address scenario stays quiet', async () => {
  const {el,output,submit} = demoPage();
  el('behavior').value = 'submit';
  el('email').value = 'river@example.test';
  el('email').input();
  assert.ok(output().includes('Watching an email field'));
  assert.match(el('explain').textContent,/No request yet/);
  await submit();
  assert.ok(output().includes('Waiting for an email field'));
  assert.match(el('explain').textContent,/No alert/);
  el('behavior').value = 'different';
  el('behavior').change();
  await until(() => /different address/.test(el('explain').textContent));
  assert.equal(el('toast').hidden,true);
  assert.ok(!output().includes('metrics.example.test'));
});
test('offline example simulates a ping only on leaving the field, and reset cancels it', async () => {
  const {el,output} = demoPage();
  el('behavior').value = 'blur';
  el('email').value = 'river@example.test';
  el('email').input();
  assert.match(el('explain').textContent,/press Tab/);
  assert.ok(!output().includes('Early email match'));
  el('signup').reset();
  el('email').blur();
  assert.ok(!output().includes('Early email match'));
  el('email').input();
  el('email').blur();
  await until(() => output().includes('Early email match'));
  assert.ok(output().includes('Beacon'));
  assert.ok(!output().includes('river@example.test'));
});
test('switching modes cancels stale matches and arbitrary addresses cannot run the simulation', async () => {
  const {el,output,submit} = demoPage();
  el('email').value = 'river@example.test';
  el('email').input();
  el('behavior').value = 'submit';
  el('behavior').change();
  await submit();
  assert.ok(!output().includes('Early email match'));
  el('email').value = 'someone-else@example.test';
  el('email').input();
  await submit();
  assert.match(el('explain').textContent,/Only the sample/);
  assert.equal(el('toast').hidden,true);
  assert.ok(!output().includes('someone-else'));
});
test('status check only accepts the internal demo page and reports real listener state', async () => {
  const x = build();
  await x.start();
  assert.equal((await x.demoStatus()).listening,false);
  assert.equal(await x.demoStatus('popup.html'),undefined);
  await x.setAccess(true);
  assert.equal((await x.demoStatus('demo.html')).listening,true);
  const sent=[];
  const {el,output}=demoPage({runtime:{ id:'test',sendMessage:message=>{
    sent.push(structuredClone(message));
    return x.demoStatus();
  }}});
  await until(() => /listener is on/.test(el('connection').textContent));
  el('email').value = 'river@example.test';
  el('email').input();
  await until(() => output().includes('Early email match'));
  assert.deepEqual(sent,[{type:'demoStatus'}]);
  await x.setAccess(false);
  assert.equal((await x.demoStatus()).listening,false);
});
test('popup handles denied access, opt-in, current-page injection, demo link and turning off', async () => {
  const {document,scripts,el} = documentFor('popup.html');
  let granted = false;
  let willGrant = false;
  let injected = false;
  let created;
  const chrome = {
    permissions:{
      contains:async () => granted,
      request:async () => (granted = willGrant),
      remove:async () => { granted = false; return true; }
    },
    runtime:{ sendMessage:async () => ({ enabled:granted }), getURL:name => 'chrome-extension://mock/'+name,
      getManifest:() => JSON.parse(read('manifest.json')) },
    tabs:{
      create:data => { created=data.url; },
      query:async () => [{ url:'https://example.test',id:1 }],
      sendMessage:async () => {
        if (!injected) throw Error('New page');
        return { version,host:'example.test',notices:[] };
      }
    },
    scripting:{executeScript:async ({files}) => {
      assert.deepEqual([...files],['monitor.js']);
      injected=true;
    }}
  };
  context({chrome,document}).importScripts(...scripts);
  await until(() => el('off').hidden===false);
  assert.equal(el('version').textContent,'v'+JSON.parse(read('manifest.json')).version);
  assert.equal(injected,false);
  await el('enable').click();
  assert.equal(el('error').hidden,false);
  assert.equal(injected,false);
  willGrant=true;
  await el('enable').click();
  assert.equal(injected,true);
  assert.equal(el('current').hidden,false);
  assert.ok(JSON.stringify(el('current')).includes('example.test'));
  el('demo').click();
  assert.equal(created,'chrome-extension://mock/demo.html');
  await el('disable').click();
  assert.equal(granted,false);
  assert.equal(el('current').hidden,true);
});
test('the popup flags an older tab instead of reporting a functioning watch', async () => {
  const {document,scripts,el} = documentFor('popup.html');
  const chrome = {
    permissions:{contains:async () => true},
    runtime:{getManifest:() => ({version}),sendMessage:async () => ({enabled:true})},
    tabs:{
      query:async () => [{url:'https://shop.example.test',id:11}],
      sendMessage:async () => ({enabled:true,host:'shop.example.test',active:true,notices:[]})
    }
  };
  context({document,chrome}).importScripts(...scripts);
  await until(() => JSON.stringify(el('current')).includes('Reload this page'));
  assert.doesNotMatch(JSON.stringify(el('current')),/Watching an email field/);
});
const fixture = require('../tools/local-demo.cjs');
test('an open popup refreshes after field exit and shows a delayed alert without another click', async () => {
  const {document,scripts,el} = documentFor('popup.html');
  document.visibilityState = 'visible';
  let refresh;
  let notices = [];
  const chrome = {
    permissions:{contains:async () => true},
    runtime:{getManifest:() => JSON.parse(read('manifest.json')),sendMessage:async () => ({enabled:true})},
    tabs:{
      query:async () => [{url:'https://shop.example.test',id:11}],
      sendMessage:async () => ({version,enabled:true,host:'shop.example.test',active:true,notices})
    }
  };
  const page = context({document,chrome,setTimeout:fn=>{refresh=fn;},clearTimeout:()=>{}});
  page.importScripts(...scripts);
  await until(() => typeof refresh === 'function');
  assert.match(JSON.stringify(el('current')),/Watching an email field/);
  notices = [{host:'collector.invalid',part:'body',via:'Beacon',at:Date.now(),count:1}];
  await refresh();
  assert.match(JSON.stringify(el('current')),/Early email match/);
  assert.match(JSON.stringify(el('current')),/collector.invalid/);
});
function route(url,method='GET',host='127.0.0.1:3040',origin='http://'+host) {
  const response = {
    setHeader() {},
    writeHead(status) { this.status = status; return this; },
    end(body) { this.body = body; }
  };
  fixture.respond('127.0.0.1:3040',{url,method,headers:{host,origin},resume(){}},response);
  return response;
}

test('loopback demo explains automatic submission before the field and rejects outside requests', () => {
  const address = '127.0.0.1:3040';
  assert.equal(route('/').status,200);
  assert.match(route('/').body,/sends it to localhost.*<br>FormCanary should alert you.*before you submit.*\s+<form/);
  assert.doesNotMatch(route('/').body,/<button/);
  assert.match(route('/normal').body,/<button type="submit">Submit normally/);
  assert.match(route('/blur').body,/Click outside the field or press Tab/);
  assert.match(route('/blur').body,/<input id="mail" type="text"/);
  assert.equal(route('/fsub','POST',address,'https://another.example.test').status,404);
  assert.equal(route('/fsub','POST').status,204);
  assert.equal(route('/','GET','another.example.test').status,403);
  assert.equal(route('/early','POST',address,'https://another.example.test').status,404);
  assert.equal(route('/early','POST').status,204);
  assert.equal(route('/signup','POST').status,204);
});

function localForm(pathname='/', onRequest=async () => {}, navigator) {
  const fake={ mail:new Element(),signup:new Element(),result:new Element() };
  const attempts=[];
  const script = route('/fixture.js').body;
  const client = context({
    location:{ pathname }, Blob, navigator,
    document:{getElementById:id=>fake[id]},
    fetch:async (url,args) => {
      attempts.push({url,args});
      await onRequest(url,args);
      return {ok:route(url,'POST').status===204};
    }
  });
  vm.runInContext(script,client);
  return {
    attempts,
    enter(text) { fake.mail.value=text; fake.mail.input(); },
    blur() { fake.mail.blur(); },
    submit() { fake.signup.submit({preventDefault(){}}); },
    status() { return fake.result.textContent; }
  };
}
const settle = () => new Promise(resolve=>setTimeout(resolve,220));

test('local blur fixture waits for field exit and sends the sample once as a JSON Blob', async t => {
  const x = await enabled({beacon:true});
  t.after(() => x.setAccess(false));
  const f = localForm('/blur',undefined,x.navigator);
  f.enter('different@example.test');
  f.blur();
  f.enter('river@');
  f.blur();
  Object.assign(x.field,{value:fixture.email});
  editLabelled(x);
  f.enter(fixture.email);
  await settle();
  assert.equal(x.calls.length,0);
  assert.match(f.status(),/Nothing sent yet/);
  assert.equal(x.badge,'');
  x.event('change');
  f.blur();
  f.blur();
  assert.deepEqual(f.attempts,[]);
  assert.equal(x.calls.length,1);
  assert.equal(x.calls[0].url,'/fsub');
  assert.equal(x.calls[0].body.type,'application/json');
  assert.deepEqual(JSON.parse(await x.calls[0].body.text()),{email:fixture.email,source:'blur'});
  await x.request({...ping,url:'https://shop.example.test/fsub',requestBody:{error:'Unavailable'}});
  assert.equal(x.badge,'1');
  assert.equal((await x.snapshot()).notices[0].count,1);
});

test('typing triggers a single automatic loopback request without blur or a click', async () => {
  const f=localForm();
  for (let n=1;n<=fixture.email.length;n++) f.enter(fixture.email.slice(0,n));
  await until(()=>f.status().includes('Localhost received'));
  f.enter(fixture.email);
  await settle();
  assert.deepEqual(f.attempts.map(a=>a.url),['/early']);
  assert.equal(f.attempts[0].args.body,JSON.stringify({email:fixture.email}));
});
test('partial, unrelated and quickly corrected input stay local to the field', async () => {
  const f=localForm();
  f.enter('river@');
  f.enter('other@example.test');
  f.enter(fixture.email);
  f.enter(fixture.email+'.other');
  await settle();
  assert.equal(f.attempts.length,0);
});
test('pasting the sample triggers a real matcher decision in the mock extension', async () => {
  const x=await enabled();
  x.field.value=fixture.email;
  const f=localForm('/',async (url,args) => {
    await x.request({url:'http://127.0.0.1:3040'+url, initiator:'http://127.0.0.1:3040',
      requestBody:{raw:[{bytes:new TextEncoder().encode(args.body).buffer}]}});
  });
  x.event('input');
  f.enter(fixture.email);
  await until(()=>x.badge==='1');
  const snapshot=await x.snapshot();
  assert.equal(snapshot.notices[0].host,'127.0.0.1');
  assert.equal(snapshot.notices[0].part,'body');
  assert.equal(snapshot.notices[0].count,1);
});
test('normal comparison waits for submission and never sends another address', async () => {
  const f=localForm('/normal');
  f.enter('someone@example.test');
  f.submit();
  f.enter(fixture.email);
  await settle();
  assert.equal(f.attempts.length,0);
  f.submit();
  await until(()=>f.status()==='Normal submission complete.');
  assert.deepEqual(f.attempts.map(a=>a.url),['/signup']);
  assert.equal(f.attempts[0].args.body,JSON.stringify({email:fixture.email}));
});
