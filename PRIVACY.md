# FormCanary privacy and limits

## Your choice

Monitoring starts after you grant access in the popup. Site access applies across supported pages until you revoke it. Use the **On** switch to turn it off, or remove the extension in Chrome. Incognito windows stay off unless you also turn on **Allow in Incognito** in Chrome’s extension details, where FormCanary runs in a separate split worker with isolated in-memory state. The offline demo is available without access.

## What Chrome provides

FormCanary uses two API permissions.

- **scripting** registers two top-frame scripts when monitoring is enabled. An isolated script tracks eligible edits. A second script runs in the page’s own JavaScript environment to observe a limited set of beacons. The popup can start the isolated script on an already open tab. Refresh the tab to load both scripts at document start.
- **webRequest** observes supported outgoing requests without changing or blocking them. [Chrome requires access to the initiator and the destination](https://developer.chrome.com/docs/extensions/reference/api/webRequest). An analytics endpoint can be on a different site, so both HTTP and HTTPS host patterns are optional at install and requested together when you turn monitoring on.

These are broad permissions. Chrome can supply URLs and bodies containing sensitive data, including unrelated fields, even before FormCanary filters the event. This build has no remote service, tracking, persistent history, advertising or runtime dependencies. It has no permission for browser cookies, history, downloads or persistent extension storage. It does not ask for request headers or response contents.

## How a check works

1. On supported top-level pages, a trusted input or change event on an editable email control starts a watch. FormCanary looks at type, autocomplete, input mode, name, ID, accessible labels and placeholder text to recognize email fields. It keeps weak references to up to five controls and their forms. It ignores password controls. It marks a document active without sending the typed address to the worker.
2. The worker skips requests outside supported page contexts and checks for an active document before parsing. It handles Chrome’s Fetch/XHR, ping, image and other categories. The matcher checks a bounded URL and selected form values, UTF-8 text, URL-encoded data and JSON. It skips common sensitive key names. This filter cannot identify every sensitive value.
3. The matcher generates one random prefix per request. It uses Web Crypto to produce temporary SHA-256 comparison values for up to 16 candidate addresses. It passes these values and the prefix to the isolated script in the same document, together with the hostname, time, channel and match location. Treat the comparison values as sensitive. They are never saved to disk.
4. The script compares the current field value locally, ignoring case and surrounding whitespace. It keeps no typed-value history. The field must still be connected and eligible. A trusted native submit or reset event ends the watch for its form. An edit can start a new watch. A page hide clears all watches and alerts.
5. The isolated script holds up to ten alert groups in memory with destination hostname, time, category, match location, source and count. It counts incomplete checks separately, without recording their destinations. The worker keeps a bounded cache of tab and document IDs, activity deadlines and temporary comparison prefixes. While a field is active, the worker and isolated script can also remember whether a request or beacon was observed. The status signal contains only an event time and a beacon flag. It does not keep a list of unrelated requests. Chrome stores the site access decision and dynamic script registration across restarts.

## Beacon checks

Some `navigator.sendBeacon` uploads may have no readable body in the extension’s network event. On newly loaded pages, a small script wraps this browser method and calls the original with the original arguments. While a field is active, it can inspect a successfully queued, non-file Blob of up to 64 KiB containing JSON, form-encoded data or text. It uses the same matcher as the worker. It does not look up form values, change the upload, send an extra request or replay a beacon.

The scripts set up a message port at document start. The isolated script signals when a watch starts and ends. The page script sends temporary comparison values, a hostname and a time through the port. A comparison of the destination URL uses a random prefix for that watch and omits the fragment. The isolated script pairs this result with a browser-observed POST ping in the same document, to the same destination, within 1.5 seconds. Each observation can be paired once. There are at most 16 pending observations. The popup marks these matches **Body via page script**.

The page controls its JavaScript environment. It can interfere with the wrapper or its messages. Rapid requests to the same endpoint can be ambiguous. An isolated page signal cannot trigger an alert by itself. Incomplete checks are a count of known gaps. Chrome can also omit entire events. Reload open pages after granting or revoking access to ensure they reflect the current settings.

The on-page notice can be observed, hidden or imitated by a website. Verify it using the extension popup. Real FormCanary alerts never ask you to click a link, supply information or sign in.

## Where it falls short

- The extension observes request attempts. It cannot confirm successful delivery, retention, the script responsible, or whether the action was intentional.
- A host differing from the page hostname might belong to the same organization. A first-party endpoint might forward data to others.
- Text inputs can be recognized by example addresses, common newsletter field names and a limited set of email labels in English, Dutch, German, French, Italian and Spanish. Some fields will be missed or misidentified. Nested frames, some autofill, closed shadow roots and requests from background workers can escape observation.
- Monitoring expires five minutes after the last edit. Navigation, quick edits, custom submit buttons, direct programmatic submissions, form replacement and requests close to submission can change the result. A single-page route change may preserve the document and its list.
- The matcher targets common ASCII addresses. It can miss aliases, internationalized addresses, malformed encodings, transformed values, non-text bodies, streaming uploads, multipart data, headers, WebSocket messages and browser-restricted traffic. It limits URL length to 16,384 characters and raw request bodies to 65,536 bytes. Long requests may be skipped entirely.
- The extension is an experimental visibility aid. No alert does not mean that a page is private.
