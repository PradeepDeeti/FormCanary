// Runs at document_start in the page's MAIN world. Do not read DOM fields,
// change a request or publish its data on the window. Chrome can omit the
// body of a Blob beacon from webRequest even when DevTools shows the JSON.
(() => {
  'use strict';
  const inspector = FormCanaryInspector;
  if (document.readyState !== 'loading') return;
  const prototype = Navigator.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'sendBeacon');
  if (!descriptor?.configurable || typeof descriptor.value !== 'function') return;

  const ready = 'formcanary:ready:1';
  const connect = 'formcanary:connect:1';
  const now = Date.now;
  const apply = Reflect.apply;
  const define = Object.defineProperty;
  const get = Object.getOwnPropertyDescriptor;
  const size = get(Blob.prototype, 'size').get;
  const type = get(Blob.prototype, 'type').get;
  const read = Blob.prototype.arrayBuffer;
  const resolveURL = URL;
  const href = get(URL.prototype,'href').get;
  let until = 0;
  let generation = 0;
  let scope;
  let pending = 0;
  let linked = false;

  function offer() {
    if (linked || document.readyState !== 'loading') return;
    const { port1, port2 } = new MessageChannel();
    // Both scripts are registered at document_start. The port handoff is
    // synchronous and contains no request information, regardless of order.
    if (window.dispatchEvent(new MessageEvent(connect, { ports:[port2], cancelable:true }))) {
      port1.close();
      port2.close();
      return;
    }
    linked = true;
    window.removeEventListener(ready, offer, true);
    const publish = port1.postMessage.bind(port1);

    async function check(url, body, at, ticket) {
      if (!(body instanceof Blob) || body instanceof File) return;
      if (url instanceof resolveURL) url = apply(href,url,[]);
      if (typeof url !== 'string' || url.length > inspector.maxUrl) return;
      if (apply(size, body, []) > inspector.maxBody ||
          !/^(?:application\/(?:[a-z0-9.+-]+\+)?json|application\/x-www-form-urlencoded|text\/plain)?(?:;|$)/i.test(apply(type, body, []))) return;
      const target = new resolveURL(url, document.baseURI);
      if (target.protocol !== 'https:' && target.protocol !== 'http:') return;
      const [bytes, endpoint] = await Promise.all([apply(read, body, []),inspector.endpointTag(scope,target.href)]);
      if (ticket !== generation || now() >= until) return;
      // Chrome covers the URL. Run the same bounded, key-independent body
      // inspection as the worker, without exposing a path, query or raw data.
      const result = await inspector.inspect({url:target.origin+'/',timeStamp:at,type:'ping',
        requestBody:{raw:[{bytes}]}});
      if (ticket !== generation || now() >= until || result?.type === 'gap') return;
      publish({host:target.hostname, endpoint, at, nonce:result?.nonce || '',
        proofs:result?.candidates.map(item => item.digest) || [], incomplete:!!result?.incomplete});
    }

    const wrapper = new Proxy(descriptor.value, {
      apply(native, receiver, args) {
        // Preserve the browser's receiver checks, exceptions and return value.
        const queued = apply(native, receiver, args);
        if (queued && now() < until && pending < 8) {
          pending++;
          const done = () => { pending--; };
          check(args[0], args[1], now(), generation).then(done, done);
        }
        return queued;
      }
    });
    port1.onmessage = ({data}) => {
      if (data?.type === 'watch' && typeof data.scope === 'string' && data.scope.length === 36) {
        if (scope !== data.scope) generation++;
        scope = data.scope;
        until = Math.min(data.until,now() + 300000);
        return;
      }
      generation++;
      scope = null;
      until = 0;
      if (data === 'stop') {
        port1.close();
        if (get(prototype, 'sendBeacon')?.value === wrapper) define(prototype, 'sendBeacon', descriptor);
      }
    };
    define(prototype, 'sendBeacon', { ...descriptor, value:wrapper });
  }
  window.addEventListener(ready, offer, { once:true, capture:true });
  window.addEventListener('DOMContentLoaded', () => window.removeEventListener(ready, offer, true), { once:true });
  offer();
})();
