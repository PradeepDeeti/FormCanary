// The only module which reads an input. It holds weak references to edited
// email controls. There is no keystroke history or stored copy of a value.
const FormCanaryTracker = (() => {
  'use strict';
  const { normalize, fingerprint } = FormCanaryInspector;
  const { ttl } = FormCanary;
  // The renderer and Chrome's request clock can differ slightly.
  const currentAt = (record, at) => at >= record.at - 50 && at <= record.at + ttl;

  // Some form builders use type=text and numeric IDs even for email. Only
  // consider explicit field metadata. Never infer a field's purpose by reading
  // its value, scanning nearby text, or following a site-specific selector.
  // Match complete labels after removing common field-name separators. A
  // substring like "email" alone could describe a search box or a code.
  const emailHints = [
    /^(?:your|enter|enteryour|work|personal|contact|user|customer|confirm|newsletter)?email(?:address)?(?:required|optional)?$/,
    /^(?:(?:je|jouw|uw|nieuwsbrief|newsletter)?emailadres|vul(?:je|jouw|uw)?emailadresin)(?:verplicht|optioneel)?$/,
    /^(?:ihre|deine)?emailadresse$/,
    /^(?:votre)?adresseemail$/,
    /^(?:tu)?correoelectr[oó]nico$/,
    /^indirizzoemail$/
  ];
  function emailHint(text) {
    if (typeof text !== 'string' || !text || text.length > 120) return false;
    const hint = text.toLowerCase().normalize('NFC').replace(/[\s_.*:()\[\]\u2010\u2011-]/g, '');
    return emailHints.some(pattern => pattern.test(hint));
  }

  function labelled(field) {
    if (emailHint(field.name) || emailHint(field.id) || emailHint(field.placeholder) ||
        normalize(field.placeholder) || emailHint(field.getAttribute?.('aria-label'))) return true;
    const labels = field.labels;
    for (let i = 0; i < Math.min(labels?.length || 0, 4); i++) {
      if (emailHint(labels[i].textContent)) return true;
    }
    const ids = field.getAttribute?.('aria-labelledby');
    if (!ids || ids.length > 256) return false;
    const root = field.getRootNode();
    const text = ids.trim().split(/\s+/, 4).map(id => root.getElementById(id)?.textContent || '');
    return emailHint(text.join(' '));
  }

  function eligible(field) {
    if (!field?.isConnected || field.disabled || field.readOnly) return false;
    if (field.type === 'email') return true;
    if (field.type !== 'text') return false;
    const autocomplete = field.autocomplete?.toLowerCase().split(/\s+/) || [];
    if (autocomplete.some(token => /password|one-time-code|^cc-/.test(token))) return false;
    if (/password|passwd|passcode|wachtwoord|verificatiecode|bevestigingscode|secret|token|otp|cvv|cvc|(?:^|[\W_])(?:pin|code)(?:$|[\W_])/i.test(
        [field.name,field.id].join(' '))) return false;
    return field.inputMode === 'email' || autocomplete.includes('email') || labelled(field);
  }

  class Tracker {
    #records = [];
    #expired = false;

    get active() {
      this.#expire();
      return this.#records.length > 0;
    }

    get deadline() {
      this.#expire();
      return this.#records.length ? this.#records[0].at + ttl : 0;
    }

    get expired() {
      this.#expire();
      return this.#expired;
    }

    watchingAt(at) {
      this.#expire();
      return this.#records.some(record => currentAt(record, at));
    }

    #expire() {
      const cutoff = Date.now() - ttl;
      if (this.#records.length && this.#records[0].at < cutoff) this.#expired = true;
      this.#records = this.#records.filter(({ field, at }) => at >= cutoff && eligible(field.deref()));
    }

    edit(field) {
      if (!eligible(field)) return false;
      this.#expire();
      this.#expired = false;
      this.#records = this.#records.filter(item => item.field.deref() !== field);
      this.#records.unshift({ field: new WeakRef(field), form: field.form ? new WeakRef(field.form) : null, at: Date.now() });
      this.#records.length = Math.min(5, this.#records.length);
      return true;
    }

    finish(form) {
      this.#records = this.#records.filter(item => item.form?.deref() !== form && item.field.deref()?.form !== form);
    }

    clear() { this.#records = []; this.#expired = false; }

    async match(sample) {
      this.#expire();
      for (const record of this.#records) {
        const field = record.field.deref();
        if (!eligible(field) || field.form !== (record.form ? record.form.deref() : null)) continue;
        if (!currentAt(record, sample.at)) continue;
        const value = normalize(field.value);
        if (!value) continue;
        const proof = await fingerprint(sample.nonce, value);
        if (!this.#records.includes(record) || !eligible(field) ||
            field.form !== (record.form ? record.form.deref() : null) || Date.now() > record.at + ttl) continue;
        const hit = sample.candidates.find(item => item.digest === proof);
        if (hit) return { host: sample.host, part: hit.part, via: sample.via, at: sample.at,
          ...(sample.correlated ? {correlated:true} : {}) };
      }
      return null;
    }
  }
  return Tracker;
})();
