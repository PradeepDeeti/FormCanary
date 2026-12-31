// Isolated world. A page signal alone must never create an alert. Pair it
// with an unreadable POST ping from Chrome in this document and then let
// the existing tracker compare against a still-active, user-edited field.
const FormCanaryBeacons = (() => {
  'use strict';
  const windowMs = 1500;
  class Beacons {
    #port;
    #waiting = [];
    #scope = null;
    #until = 0;

    constructor(signal) {
      if (document.readyState !== 'loading') return;
      const connect = 'formcanary:connect:1';
      const accept = event => {
        if (this.#port || !(event instanceof MessageEvent) || event.ports.length !== 1) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        this.#port = event.ports[0];
        this.#port.onmessage = ({ data }) => {
          if (!this.#scope || Date.now() >= this.#until || typeof data?.host !== 'string' || data.host.length > 255 ||
              typeof data.endpoint !== 'string' || !/^[a-f0-9]{64}$/.test(data.endpoint) ||
              !Array.isArray(data.proofs) || data.proofs.length > FormCanaryInspector.maxAddresses ||
              typeof data.nonce !== 'string' || data.nonce.length !== (data.proofs.length ? 36 : 0) ||
              !data.proofs.every(proof => typeof proof === 'string' && /^[a-f0-9]{64}$/.test(proof)) ||
              !Number.isFinite(data.at) || Math.abs(Date.now() - data.at) > windowMs) return;
          this.#pair({host:data.host, endpoint:data.endpoint, at:data.at, nonce:data.nonce,
            proofs:data.proofs, incomplete:!!data.incomplete});
        };
        if (this.#scope) this.watch(this.#until);
      };
      window.addEventListener(connect, accept, { capture:true, signal });
      window.dispatchEvent(new Event('formcanary:ready:1'));
      window.addEventListener('DOMContentLoaded', () => window.removeEventListener(connect,accept,true),
        { once:true, signal });
    }

    get connected() { return !!this.#port; }
    get scope() { return this.#port ? this.#scope : null; }

    watch(until) {
      if (this.#until <= Date.now()) {
        this.#scope = null;
        this.clear();
      }
      this.#until = until;
      if (until > Date.now()) {
        this.#scope ??= crypto.randomUUID();
        this.#port?.postMessage({type:'watch',scope:this.#scope,until});
      } else {
        this.#scope = null;
        this.clear();
        this.#port?.postMessage('idle');
      }
    }

    clear() {
      for (const item of this.#waiting) {
        clearTimeout(item.timer);
        item.resolve?.(null);
      }
      this.#waiting = [];
    }

    stop() {
      this.#scope = null;
      this.clear();
      this.#port?.postMessage('stop');
      this.#port?.close();
      this.#port = null;
    }

    sample({host, endpoint, at}) {
      if (!this.#port || !this.#scope || !endpoint || Date.now() >= this.#until) return null;
      return new Promise(resolve => this.#pair({ host, endpoint, at, resolve }));
    }

    #pair(item) {
      const index = this.#waiting.findIndex(other => !!other.resolve !== !!item.resolve &&
        other.host === item.host && other.endpoint === item.endpoint && Math.abs(other.at - item.at) <= windowMs);
      if (index !== -1) {
        const [other] = this.#waiting.splice(index, 1);
        clearTimeout(other.timer);
        const ping = item.resolve ? item : other;
        const proof = item.resolve ? other : item;
        ping.resolve({
          host:ping.host, at:ping.at, via:'Beacon', nonce:proof.nonce,
          candidates:proof.proofs.map(digest => ({digest,part:'body'})), incomplete:proof.incomplete,
          correlated:true
        });
        return;
      }
      if (this.#waiting.length >= 16) {
        const oldest = this.#waiting.shift();
        clearTimeout(oldest.timer);
        oldest.resolve?.(null);
      }
      item.timer = setTimeout(() => {
        this.#waiting = this.#waiting.filter(other => other !== item);
        item.resolve?.(null);
      }, windowMs);
      this.#waiting.push(item);
    }
  }
  return Beacons;
})();
