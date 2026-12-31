'use strict';
const http = require('node:http');

// A real form and actual HTTP requests for manual / browser testing. The only
// address the fixture can send is this literal, regardless of the field's value.
const email = 'river@example.test';
function markup(path) {
  const normal = path === '/normal';
  const blur = path === '/blur';
  const instructions = blur
    ? 'Enter <code>' + email + '</code> and keep the cursor in the field. No request should go out yet.<br>Click outside the field or press Tab. This sends the sample to localhost and FormCanary should alert you.'
    : normal
    ? 'Enter <code>' + email + '</code>. This form waits for you to submit.<br>FormCanary should stay quiet because the request comes after submission.'
    : 'As soon as you enter <code>' + email + '</code>, this page sends it to localhost.<br>FormCanary should alert you because the request happens before you submit.';
  const control = normal ? '<button type="submit">Submit normally</button>' : '';
  const compare = [
    ['/', 'Try automatic detection'],
    ['/blur', 'Test leaving the email field'],
    ['/normal', 'Compare with a normal signup']
  ].filter(([href]) => href !== path).map(([href,text]) => '<a href="'+href+'">'+text+'</a>').join(' · ');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>FormCanary · Local browser test</title>
  <style>
    *{box-sizing:border-box}
    body{max-width:43rem;margin:10vh auto;padding:1.5rem;color:#103d36;background:#fcfcf8;font:16px/1.55 system-ui,sans-serif}
    header{display:flex;gap:1rem;align-items:center;justify-content:space-between;font-weight:720;font-size:19px;letter-spacing:-.5px}
    header span{padding:5px 11px;border-radius:24px;background:#e0f6e9;color:#16634f;letter-spacing:0;font-size:13px;font-weight:650}
    h1{font-size:clamp(28px,5vw,39px);line-height:1.12;letter-spacing:-.04em;margin:1.2em 0 .4em}
    code{font-size:1em;font-weight:700;user-select:all}
    form{display:grid;gap:.7rem;padding:1.4rem;margin:1.4rem 0;background:#e0f6e9;border-radius:18px}
    label{font-weight:640}
    input,button{font:inherit;color:inherit;min-width:0;padding:.8em;border:1px solid #86ae99;border-radius:10px}
    button{cursor:pointer;background:#103d36;color:white}
    a{color:#087258;font-weight:600;text-underline-offset:3px}
    :focus-visible{outline:3px solid #196ebc;outline-offset:3px}
    #result{margin:0;font-size:14px;min-height:1.55em}
    footer{margin:2rem 0 0;color:#47645b;font-size:14px}
  </style>
</head>
<body>
  <header>FormCanary <span>Local browser test</span></header>
  <main>
    <h1>${blur ? 'Leave the email field' : normal ? 'Submit a normal signup' : 'Watch for an automatic alert'}</h1>
    <p id="instructions">${instructions}</p>
    <form autocomplete="off" id="signup">
      <label for="mail">${blur ? 'Email*' : 'Demo email'}</label>
      <input id="mail" type="${blur ? 'text' : 'email'}" autocomplete="off" spellcheck="false" autocapitalize="none"
             placeholder="${blur ? 'example@email.test' : email}" aria-describedby="instructions result" required>
      ${control}
      <p id="result" role="status">Type or paste the sample address above.</p>
    </form>
    ${compare}
  </main>
  <footer>Only the sample address can be sent. The request stays on this computer at 127.0.0.1. Keep FormCanary turned on for this test.</footer>
  <script src="/fixture.js"></script>
</body>
</html>`;
}

// Serialize this function into the local page. Only the known literal can
// enter the request body. No real address, partial entry or form data is sent.
function runForm(sample) {
  const form = document.getElementById('signup');
  const field = document.getElementById('mail');
  const result = document.getElementById('result');
  const normal = location.pathname === '/normal';
  const blur = location.pathname === '/blur';
  let queued;
  let sent = false;
  let revision = 0;
  async function send() {
    if (sent || field.value !== sample) return;
    const ticket = revision;
    sent = true;
    result.textContent = 'Sending the sample to localhost…';
    try {
      const response = await fetch(normal ? '/signup' : '/early', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email:sample})
      });
      if (ticket !== revision) return;
      if (!response.ok) throw new Error();
      result.textContent = normal ? 'Normal submission complete.' : 'Localhost received the sample. Look for the FormCanary alert.';
    } catch {
      if (ticket !== revision) return;
      sent = false;
      result.textContent = 'Could not reach localhost. Restart the demo server and open the new link.';
    }
  }
  field.addEventListener('input', () => {
    if (sent && field.value === sample) return;
    clearTimeout(queued);
    revision++;
    sent = false;
    if (field.value !== sample) {
      result.textContent = sample.startsWith(field.value)
        ? 'Type or paste the sample address above.'
        : 'Only the exact sample address works. Nothing was sent for this entry.';
      return;
    }
    if (normal) {
      result.textContent = 'Ready. The request will wait for submission.';
      return;
    }
    if (blur) {
      result.textContent = 'Nothing sent yet. Press Tab or click outside the field.';
      return;
    }
    // Allow the extension to register the edit before a one-event paste sends.
    queued = setTimeout(send, 150);
  });
  if (blur) field.addEventListener('blur', () => {
    if (sent || field.value !== sample) return;
    const payload = new Blob([JSON.stringify({email:sample,source:'blur'})], {type:'application/json'});
    sent = navigator.sendBeacon('/fsub',payload);
    result.textContent = sent
      ? 'Sample queued for localhost. Look for the FormCanary alert.'
      : 'The browser did not queue this request. Try again.';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (normal) send();
  });
}
const client = '(' + runForm.toString() + ')(' + JSON.stringify(email) + ');';

function respond(address,req,res) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');
    if (req.headers.host !== address) return res.writeHead(403).end();
    if (req.method === 'GET' && ['/', '/normal', '/blur'].includes(req.url)) return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(markup(req.url));
    if (req.method === 'GET' && req.url === '/fixture.js') return res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'}).end(client);
    if (req.method === 'POST' && ['/early','/signup','/fsub'].includes(req.url) && req.headers.origin === 'http://' + address) {
      req.resume();
      return res.writeHead(204).end();
    }
    res.writeHead(404).end();
}
async function start() {
  const server = http.createServer((req,res) => respond('127.0.0.1:' + server.address().port,req,res));
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(0, '127.0.0.1',resolve);
  });
  return { url:'http://127.0.0.1:' + server.address().port, server };
}
module.exports = { start, email, respond };
if (require.main === module) {
  start().then(({url}) => {
    console.log('Open ' + url + ' in Chrome for automatic detection.');
    console.log('Open ' + url + '/blur to test a beacon when you leave the field.');
    console.log('Press Ctrl+C to stop.');
  }).catch(error => {
    console.error('Could not start the localhost demo (' + (error.code || 'unknown error') + ').');
    process.exitCode = 1;
  });
}
