# FormCanary

<img src="extension/icons/watch.svg" alt="" width="160" align="right">

**Can a website send my email address even if I never hit Submit?**

On one site I tested, all I did was click outside the email field. My test address showed up in Chrome’s Network tab right away.

We built FormCanary so you don’t have to keep DevTools open. It’s an experimental Chrome extension that alerts you if your address shows up in a request before FormCanary sees a form submission.

**Off by default.** Checks run locally. No backend, analytics or saved browsing history. FormCanary doesn’t block requests.

[Try it offline](#try-it-without-site-access) · [Install in Chrome](#load-in-desktop-chrome) · [Test a real request](#check-a-real-request-locally) · [Privacy](PRIVACY.md)

## Try it without site access

On GitHub, choose **Code → Download ZIP**. Unzip it and open [`extension/demo.html`](extension/demo.html) in Chrome. No install or server needed. Already installed? Click **Try a sample signup** in the popup.

Type or paste `river@example.test` for an instant simulated alert.

<details>
<summary>What else can I try in the dropdown?</summary>

- **Share the email when I leave the field** — Press Tab or click elsewhere for a beacon alert.
- **Wait until I submit** — Click **Submit signup**. No alert.
- **Share a different address** — No alert. The addresses don’t match.

The demo uses the real matcher with simulated requests. It skips Chrome’s network events and toolbar badge. If you opened it from the popup, **Test the installed extension** also tells you whether the worker is listening for requests.

</details>

## Load in desktop Chrome

1. Open `chrome://extensions`, enable **Developer mode** and click **Load unpacked**.
2. Select `extension/` from the source or the folder containing `manifest.json` from the Chrome ZIP. Keep that folder in place.
3. Pin FormCanary and open the popup. Review the [permissions](PRIVACY.md). Chrome requires broad access to see [both the page and destination](https://developer.chrome.com/docs/extensions/reference/api/webRequest). I’d use a separate test profile.
4. Click **Turn on alerts**, grant access, refresh open pages and edit an email field.

**Clear alerts** only clears this page’s list. Click the **On** switch to stop monitoring and revoke access.

<details>
<summary>Updating an existing install?</summary>

Using a ZIP? Replace the original unpacked files first. Reload FormCanary in `chrome://extensions`, check the popup version and refresh your test page. If warned about an older script, reload the page and edit the field again.

</details>

## What actually triggers an alert?

Clicking away alone won’t do it. A request has to include the email you entered. It could be an analytics call while you type, a **Beacon** when you leave the field or an account check on the same hostname (**Page host**).

You’ll see a toolbar badge and a brief alert. Here’s an example using a fake domain.

> **Email in an early request**
>
> A request to `metrics.example.test` included your email before we saw a form submission.

Open the popup for the hostname, time, request type and match location (URL or body).

Checks stop for that form on a native submit or reset, or five minutes after your last edit. Custom buttons that send data without firing a submit event can still trigger alerts.

A request can fail. We can’t tell who owns the destination, whether they stored your email or whether you consented. A quiet page can still share data.

<details>
<summary>What do the popup messages mean?</summary>

- **Waiting for an email field** — No recognized field is active. Refresh tabs left open during setup or updates.
- **Watching an email field** — Clicking away keeps the check active. The popup shows no supported traffic, ordinary requests or beacons. Unrelated traffic can change this status without an alert.
- **Some checks were incomplete** — Missing or unsupported data alone won’t trigger an alert. A POST can be empty. Only requests Chrome reports count.
- **Email check interrupted** — Edit again after an error. Reload if it persists. Earlier alerts remain after errors or expiry.
- **Early email match** — **Body via page script** means FormCanary paired a beacon body from the page with a Chrome network event. That pairing can be imperfect.

</details>

<details>
<summary>What can it miss?</summary>

FormCanary covers top-level HTTPS pages and HTTP on `localhost` or `127.0.0.1`. Internal Chrome pages and protected pages are excluded. Incognito windows stay off until you turn on **Allow in Incognito** in `chrome://extensions`.

It recognizes trusted edits in email fields and text inputs with email labels or hints like `E-mailadres`, even on forms added later. It can miss frames, unmarked fields, some autofill, transformed addresses, large requests and activity near submission or navigation.

</details>

## Check a real request locally

Turn on alerts. Run `npm run demo` in the source folder (Node.js 22+). Open each printed link in Chrome and enter `river@example.test`.

- `/` — Stay in the field. A fetch to localhost triggers an alert.
- `/blur` — No alert while typing. Pause, then press Tab or click away. Expect one alert for the JSON beacon.
- `/normal` — Click **Submit normally**. No early alert.

The demo only sends the hardcoded sample address to localhost. Stop with Ctrl+C. The server is optional. FormCanary never proxies your traffic or installs a certificate.

## Development

You can load the checkout as is. No runtime dependencies.

- `npm test` checks the generated scripts and runs offline tests (Node.js 22+).
- `npm run package` creates the Chrome and source ZIPs, the standalone demo and `SHA256SUMS` in `dist/` (requires `zip`).

[Contributing](CONTRIBUTING.md) covers the code, Chromium tests and package checks. Use fake data in issues. [Report security issues privately](SECURITY.md).

Inspired by [Leaky Forms, USENIX Security 2022](https://www.usenix.org/conference/usenixsecurity22/presentation/senol). Its historical findings don’t measure FormCanary’s coverage.

[MIT license](LICENSE)
