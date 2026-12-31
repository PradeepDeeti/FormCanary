// In each injected script this binding is private to its enclosing function.
// The worker and offline demo load the same source as a classic script.
const FormCanaryInspector = (() => {
  'use strict';
  const encoder = new TextEncoder();
  const uuid = crypto.randomUUID.bind(crypto);
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const encode = encoder.encode.bind(encoder);
  const parse = JSON.parse;
  const address = /^[a-z0-9.!#$%&'*+/=?^_{}|~-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}$/i;

  function normalize(value) {
    if (typeof value !== 'string' || value.length > 260) return '';
    const text = value.trim().toLowerCase();
    if (text.length > 254 || !address.test(text)) return '';
    const [local, domain] = text.split('@');
    if (local.startsWith('.') || local.endsWith('.') || text.includes('..')) return '';
    if (domain.split('.').some(part => !part || part.length > 63 || /^-|-$/.test(part))) return '';
    return text;
  }

  // Fresh random prefix for each individual request. No stable identifiers.
  async function fingerprint(nonce, email) {
    const bytes = await digest('SHA-256', encode(nonce + '\0' + email));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
  }

  // Bind the two observations to the same network destination. Fragments
  // never go to the server. A fresh scope is used for each active watch.
  async function endpointTag(scope, destination) {
    const url = new URL(destination);
    url.hash = '';
    return fingerprint(scope, 'destination\0' + url.href);
  }

  const maxBody = 64 * 1024;
  const maxUrl = 16 * 1024;
  const maxAddresses = 16;
  const secretKey = /pass(word|wd|code)?|secret|token|authorization|cookie|session|credential|api[-_]?key|card[-_]?number|security[-_]?code|(^|[_-])(cvv|pin|otp)($|[_-])/i;
  const kinds = { xmlhttprequest: 'Fetch / XHR', ping: 'Beacon', image: 'Image', other: 'Other' };

  // Extract only ordinary, complete addresses. The result is used locally and
  // immediately replaced with one-request fingerprints before crossing contexts.
  function findAddresses(url, body) {
    const hits = new Map();
    let work = 2048;
    let incomplete = false;
    const skipped = () => ({hits, incomplete:true});
    function scan(text, part) {
      if (typeof text !== 'string' || !text.includes('@') || hits.size >= maxAddresses) return;
      // Deliberately conservative delimiters avoid suffix matches inside a longer address.
      const pattern = /(?:^|[\s'"<>()\[\],;:=\/?&])([a-z0-9.!#$%*+^_{}|~-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63})(?=$|[\s'"<>()\[\],;:\/?#&])/gi;
      for (const match of text.matchAll(pattern)) {
        const email = normalize(match[1]);
        if (email && !hits.has(email)) hits.set(email, part);
        if (hits.size >= maxAddresses) break;
      }
    }
    function decode(value) {
      try { return decodeURIComponent(value); } catch { return value; }
    }
    function params(entries, part) {
      for (const [key, val] of entries) {
        if (--work < 0 || hits.size >= maxAddresses) break;
        if (!secretKey.test(key)) scan(val, part);
      }
    }
    function walk(value, depth) {
      if (--work < 0 || depth > 12 || hits.size >= maxAddresses) {
        incomplete = true;
        return;
      }
      if (typeof value === 'string') scan(value, 'body');
      else if (value && typeof value === 'object') {
        for (const key of Object.keys(value)) {
          if (work < 0) break;
          if (!secretKey.test(key)) walk(value[key], depth + 1);
        }
      }
    }

    if (url.length <= maxUrl) {
      const dest = new URL(url);
      scan(decode(dest.pathname), 'url');
      params(dest.searchParams, 'url');
    }
    if (body?.error) return skipped();
    if (body?.formData) {
      let left = maxBody;
      for (const [key, values] of Object.entries(body.formData)) {
        if (--work < 0 || (left -= key.length) < 0) return skipped();
        if (secretKey.test(key) || !Array.isArray(values)) continue;
        for (const value of values) {
          if (typeof value !== 'string') continue;
          if (--work < 0 || (left -= value.length) < 0) return skipped();
          scan(value, 'body');
        }
      }
    } else if (body?.raw?.length) {
      const chunks = body.raw;
      if (chunks.length > 64 || chunks.some(chunk => !chunk.bytes || chunk.file)) return skipped();
      const bytes = chunks.reduce((sum, item) => sum + item.bytes.byteLength, 0);
      if (bytes > maxBody) return skipped();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let raw;
      try {
        raw = chunks.map(c => decoder.decode(c.bytes, { stream: true })).join('') + decoder.decode();
      } catch { return skipped(); }
      if (raw.includes('\0') || raw.startsWith('--')) return skipped();
      const trimmed = raw.trimStart();
      if (/^[\["{]/.test(trimmed)) {
        try { walk(parse(raw), 0); } catch { return skipped(); }
      } else if (raw.includes('=')) {
        params(new URLSearchParams(raw), 'body');
      } else {
        scan(raw, 'body');
      }
    }
    return {hits, incomplete:incomplete || work < 0 || hits.size >= maxAddresses};
  }

  async function inspect(details) {
    if (!Object.hasOwn(kinds, details.type)) return null;
    const at = details.timeStamp;
    const via = kinds[details.type];
    if (details.url.length > maxUrl) return {type:'gap', via, at};
    const url = new URL(details.url);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const body = details.requestBody;
    const {hits, incomplete} = findAddresses(details.url, body);
    const missing = ['POST','PUT','PATCH'].includes(details.method) &&
      (!body || body.error || (!Object.keys(body.formData || {}).length &&
        !body.raw?.some(part => part.file || part.bytes?.byteLength)));
    // An upload backed by a data pipe can arrive without readable bytes.
    // An empty ping is only a correlation signal, never evidence of an email.
    if (!hits.size && missing && details.type === 'ping' && details.method === 'POST') {
      return {type:'opaquePing', host:url.hostname, at};
    }
    if (!hits.size) return incomplete || missing ? {type:'gap', via, at} : null;
    const nonce = uuid();
    const candidates = await Promise.all(Array.from(hits, async ([value, part]) => ({
      digest: await fingerprint(nonce, value), part
    })));
    return {
      type: 'sample', nonce, candidates, host: url.hostname,
      via, at, incomplete:Boolean(incomplete || missing)
    };
  }

  return Object.freeze({ normalize, fingerprint, endpointTag, inspect, maxBody, maxUrl, maxAddresses });
})();
