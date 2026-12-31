# Contributing to FormCanary

Start with a reproducible example. A missed alert, an unexpected match or an unclear permission prompt is useful feedback. Use `river@example.test` and the [local demo](README.md#check-a-real-request-locally) whenever possible. Please keep real addresses, site traffic, recordings and credentials out of issues and commits. Follow [SECURITY.md](SECURITY.md) for private reports.

## Run the project

Use Node.js 22 or newer. The source checkout includes both generated content scripts, so you can [load the extension directly in Chrome](README.md#load-in-desktop-chrome) or run `npm test` without installing dependencies.

| Change | Where to start |
| --- | --- |
| Which fields start and stop a watch | [extension/tracker.js](extension/tracker.js) |
| URL and request body matching | [extension/inspect.js](extension/inspect.js) |
| Permissions, network events and badge | [extension/worker.js](extension/worker.js) |
| Input events and on-page alerts | [src/monitor.js](src/monitor.js) |
| Matching a Blob beacon to a browser event | [src/beacon.js](src/beacon.js) and [extension/bridge.js](extension/bridge.js) |
| Toolbar and demo | [extension/popup.js](extension/popup.js), [extension/panel.js](extension/panel.js) and [extension/demo.js](extension/demo.js) |

The [build script](tools/build.cjs) lists the inputs for `extension/monitor.js` and `extension/beacon.js`. Edit the inputs, run `npm run build`, and include the generated files in the same change. Reload the extension in `chrome://extensions` and refresh your test tab.

## Test a change

1. Run `npm test`. It checks for stale bundles and exercises the matcher, worker, content scripts, popup, demo and local server handlers with in-memory test doubles.
2. For a detection change, add a failing example and a nearby case that should stay quiet. For example, use the same address in a beacon before and after a native form submission.
3. Keep tests independent of live websites. Use the [local fixture](tools/local-demo.cjs) to reproduce network behavior with invented data. Check that a field edit alone never triggers an alert.
4. For permission or data-flow changes, explain what Chrome can provide, what FormCanary reads and how long it keeps that data. Update [PRIVACY.md](PRIVACY.md) and the popup as needed.

### Chromium integration

Run the following in a disposable checkout with browser and loopback access. Only this test needs Playwright and a browser download.

```sh
npm install --no-save --no-package-lock --ignore-scripts playwright@1.62.1
./node_modules/.bin/playwright install chromium --no-shell
npm run test:browser
```

The [browser test](tools/browser-check.cjs) uses temporary profiles. The original manifest must start with monitoring off. A second test copy has site permissions pre-granted so it can check script registration, an early fetch, a beacon on field exit, normal submission and the offline demo. The test does not approve Chrome’s permission prompt.

In a separate test profile, check the original manifest manually. Decline the permission request and confirm alerts stay off. Grant access, reload the local demo, then check that **On** revokes access and that alerts stop after refreshing the page.

## Check a distribution

Run `npm run package` with the `zip` command available. The [packager](tools/package.cjs) uses explicit file lists. Add any new runtime and source files to the appropriate list. Keep the version in `package.json` and `extension/manifest.json` in sync.

The output in `dist/` includes the loadable Chrome ZIP, a source ZIP, a standalone HTML demo and `SHA256SUMS`. From that directory, run `shasum -a 256 -c SHA256SUMS` on macOS or `sha256sum -c SHA256SUMS` on Linux. Checksums help detect changes to the files. They do not authenticate a publisher.

Keep build output out of Git. Before proposing a change, review `git diff --cached` and say which checks passed or could not run.
