(() => {
  'use strict';
  const make = (tag, cls, label) => {
    const element = document.createElement(tag);
    element.className = cls;
    if (label !== undefined) element.textContent = label;
    return element;
  };

  function draw(target, { host, active, expired, interrupted, activity, beaconSupport, notices = [], gaps, unavailable }, onClear) {
    const content = document.createDocumentFragment();
    if (host) content.append(make('div', 'host', host));
    if (interrupted) {
      const box = make('div','note limited');
      box.append(make('strong','','Email check interrupted'),
        make('p','','FormCanary hit an error and may have missed a request. Edit the email field again to restart checks. If this repeats, reload the page.'));
      content.append(box);
    }
    if (unavailable) {
      const box = make('div', 'hero unavailable');
      box.append(make('h1', '', 'Unavailable on this page'), make('p', '', unavailable));
      content.append(box);
    } else if (!notices.length && !interrupted) {
      const box = make('div', 'hero');
      const art = make('img', '');
      art.src = 'icons/watch.svg';
      art.alt = '';
      art.width = 184;
      art.height = 105;
      let title = 'Waiting for an email field';
      let detail = 'No field is active. If you already typed an address, FormCanary may have missed the edit or the field.';
      if (active) {
        title = 'Watching an email field';
        if (activity === 'none') detail = 'No supported requests seen yet. Checks continue when you click away.';
        else if (activity === 'request') detail = 'Chrome reported network activity. No beacon or matching email seen yet.';
        else if (activity === 'beacon') detail = 'Chrome reported a beacon. No matching email detected so far.';
        else detail = 'Checks continue when you click away. We’ll alert you if a supported request includes the address before submission.';
      } else if (expired) {
        title = 'Email check expired';
        detail = 'Five minutes have passed since the last edit. Edit the email field again to restart checks.';
      }
      box.append(art,make('h1','',title),make('p','',detail));
      content.append(box);
      if (beaconSupport === false) {
        content.append(make('p', 'note limited', 'Reload this page to enable extra checks for beacons sent when you leave a field.'));
      }
      content.append(make('p', 'note', 'Checks run locally. Requests are never blocked.'));
    } else if (notices.length) {
      const top = make('div', 'warning');
      const art = make('img', '');
      art.src = 'icons/alert.svg';
      art.width = 48;
      art.height = 48;
      art.alt = '';
      const copy = make('div', '');
      copy.append(make('h1', '', 'Early email match'), make('p', '',
        'A request included your email before we saw a form submission.'));
      top.append(art, copy);
      const heading = make('div', 'heading');
      heading.append(make('h2', '', 'Destinations'));
      if (onClear) {
        const clear = make('button', 'link', 'Clear alerts');
        clear.addEventListener('click', onClear);
        heading.append(clear);
      }
      const list = make('ul', 'notices');
      for (const notice of notices) {
        const row = make('li', '');
        const line = make('div', 'line');
        const name = make('bdi', 'domain', notice.host);
        line.append(name);
        if (notice.count > 1) line.append(make('span', 'count', '×' + notice.count));
        const when = new Date(notice.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const channel = notice.part === 'url' ? 'URL' : notice.correlated ? 'Body via page script' : 'Body';
        const type = notice.host === host ? 'Page host' : 'Different host';
        row.append(line, make('p', 'meta', [type, notice.via, channel].join(' · ')), make('time', '', when));
        list.append(row);
      }
      content.append(top, heading, list, make('p', 'note',
        'Delivery is unknown. Some sites check accounts early. If unexpected, consider using an email alias next time.'));
    }
    if (gaps?.beacons || gaps?.other) {
      const missing = [];
      if (gaps.beacons) missing.push(gaps.beacons + (gaps.beacons === 1 ? ' beacon' : ' beacons'));
      if (gaps.other) missing.push(gaps.other + (gaps.other === 1 ? ' other request' : ' other requests'));
      const box = make('div','note limited');
      box.append(make('strong','','Some checks were incomplete'),
        make('p','', 'Missing or unsupported data in ' + missing.join(' and ') + '. This alone doesn’t show an email was sent.'));
      if (onClear && !notices.length) {
        const clear = make('button','link','Clear status');
        clear.addEventListener('click',onClear);
        box.append(clear);
      }
      content.append(box);
    }
    target.replaceChildren(content);
  }
  globalThis.FormCanaryPanel = Object.freeze({ draw });
})();
