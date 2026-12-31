'use strict';
// Optional test for a machine with Playwright Chromium. Use only temporary
// profiles with copies of the extension. No normal Chrome profile is touched.
const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { start, email } = require('./local-demo.cjs');
const { setTimeout: delay } = require('node:timers/promises');

async function check() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'formcanary-test-'));
  let context;
  let fixture;
  try {
    const extension = path.join(temp,'extension');
    await fs.cp(path.join(__dirname,'..','extension'), extension, { recursive:true });
    // Deny all non-loopback connections at the test browser's proxy.
    const launch = profile => chromium.launchPersistentContext(path.join(temp,profile), {
      channel: 'chromium', headless:true, executablePath:process.env.FORMCANARY_CHROMIUM,
      args: ['--disable-extensions-except='+extension,'--load-extension='+extension,
        '--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=127.0.0.1']
    });
    const getWorker = async () => context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:10000});

    // Use the original manifest first. Checking the popup waits for access
    // reconciliation without requesting permissions or accepting a dialog.
    context = await launch('fresh-profile');
    const fresh = await getWorker();
    const popup = await context.newPage();
    await popup.goto(new URL('popup.html',fresh.url()).href);
    await popup.locator('#enable').waitFor({state:'visible'});
    assert.equal(await popup.locator('#error').isVisible(),false);
    assert.equal(await fresh.evaluate(() => chrome.webRequest.onBeforeRequest.hasListeners()),false);
    assert.equal(await fresh.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length),0);
    await context.close();
    context = undefined;
    console.log('Fresh install stays off without a webRequest listener.');

    // Simulate granted permissions in a second disposable test build only.
    fixture = await start();
    const manifestPath = path.join(extension,'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath,'utf8'));
    manifest.host_permissions = manifest.optional_host_permissions;
    delete manifest.optional_host_permissions;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    context = await launch('granted-profile');
    const worker = await getWorker();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error => errors.push(error.name));
    const deadline = Date.now() + 8000;
    while ((await worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length)) !== 2) {
      assert.ok(Date.now() < deadline,'Content script registration timed out');
      await delay(100);
    }
    const registrations = await worker.evaluate(async () => Object.fromEntries(
      (await chrome.scripting.getRegisteredContentScripts()).map(script => [script.world,script.js])
    ));
    assert.deepEqual(registrations,{ISOLATED:['monitor.js'],MAIN:['beacon.js']});
    assert.equal(await worker.evaluate(() => chrome.webRequest.onBeforeRequest.hasListeners()),true);
    const snapshot = () => worker.evaluate(async origin => {
      const tab = (await chrome.tabs.query({})).find(t => t.url?.startsWith(origin+'/'));
      return chrome.tabs.sendMessage(tab.id,{ type:'snapshot' },{frameId:0});
    }, fixture.url);
    await page.goto(fixture.url);
    assert.equal((await snapshot()).notices.length,0);
    await page.getByLabel('Demo email').fill(email);
    assert.equal((await snapshot()).active, true);
    await page.locator('#result').filter({hasText:'Localhost received the sample'}).waitFor();
    assert.equal(await page.locator('form button').count(),0);
    assert.equal(await page.getByLabel('Demo email').evaluate(el => document.activeElement === el),true);
    const until = Date.now() + 5000;
    while (!(await snapshot()).notices.length && Date.now() < until) await delay(50);
    const result = await snapshot();
    assert.equal(result.notices.length,1);
    assert.equal(result.notices[0].host,'127.0.0.1');
    assert.equal(result.notices[0].part,'body');
    assert.ok(!JSON.stringify(result).includes(email));
    await page.getByText('Test leaving the email field',{exact:true}).click();
    await page.waitForURL(fixture.url+'/blur');
    for (const dutch of [false,true]) {
      if (dutch) await page.reload();
      const loaded = await snapshot();
      assert.equal(loaded.version,manifest.version,'The tab is still using an older FormCanary script');
      assert.equal(loaded.beaconSupport,true,'Beacon listener did not connect at document start');
      const field = page.locator('#mail');
      assert.equal(await field.getAttribute('type'),'text');
      if (dutch) {
        // Isolate the placeholder case on our local fixture. No input type,
        // ID, label, name or autocomplete token identifies this as email.
        await field.evaluate(input => {
          input.labels[0].textContent = 'Nieuwsbrief';
          input.placeholder = 'E-mailadres';
        });
      } else {
        assert.equal(await field.getAttribute('placeholder'),'example@email.test');
      }
      await field.fill(email);
      const edited = await snapshot();
      assert.equal(edited.interrupted,false,'Email field recognition failed');
      assert.equal(edited.active,true,'The text field was missed');
      await delay(250);
      assert.equal((await snapshot()).notices.length,0,'An edit alone triggered a notice');
      const posted = page.waitForResponse(response => response.url() === fixture.url+'/fsub');
      await field.press('Tab');
      assert.equal((await posted).status(),204);
      const beaconDeadline = Date.now() + 5000;
      while (!(await snapshot()).notices.length && Date.now() < beaconDeadline) await delay(50);
      const afterBlur = await snapshot();
      assert.equal(afterBlur.interrupted,false);
      assert.equal(afterBlur.activity,'beacon');
      assert.equal(afterBlur.notices.length,1,'Missing alert for a JSON Blob beacon');
      assert.equal(afterBlur.notices[0].host,'127.0.0.1');
      assert.equal(afterBlur.notices[0].via,'Beacon');
      assert.equal(afterBlur.notices[0].count,1);
      assert.equal(afterBlur.notices[0].part,'body');
      assert.ok(!JSON.stringify(afterBlur).includes(email));
    }
    await page.getByText('Compare with a normal signup',{exact:true}).click();
    await page.waitForURL(fixture.url+'/normal');
    await page.getByLabel('Demo email').fill(email);
    await page.getByText('Submit normally',{exact:true}).click();
    await page.getByText('Normal submission complete.',{exact:true}).waitFor();
    await delay(300);
    assert.equal((await snapshot()).active,false);
    assert.equal((await snapshot()).notices.length,0);
    await page.goto(new URL('demo.html',worker.url()).href);
    await page.locator('#connection').filter({hasText:'listener is on'}).waitFor();
    await page.locator('#email').fill(email);
    await page.getByText('Early email match',{exact:true}).waitFor();
    await page.locator('#toast').waitFor();
    await page.locator('#behavior').selectOption('blur');
    await page.locator('#toast').waitFor({state:'hidden'});
    await page.locator('#email').press('Tab');
    await page.locator('#toast').waitFor();
    await page.locator('#preview').filter({hasText:'Beacon'}).waitFor();
    await page.locator('#behavior').selectOption('submit');
    await page.locator('#toast').waitFor({state:'hidden'});
    await page.locator('#submit').click();
    await page.locator('#explain').filter({hasText:'Signup complete. No alert'}).waitFor();
    await page.locator('#behavior').selectOption('different');
    await page.locator('#explain').filter({hasText:'different address'}).waitFor();
    await page.locator('#reset').click();
    assert.equal(await page.locator('#email').inputValue(),'');
    assert.deepEqual(errors,[]);
    console.log('Browser checks passed for early fetch, blur beacon, normal submission and the offline demo.');
  } finally {
    await context?.close();
    fixture?.server.close();
    await fs.rm(temp,{ recursive:true, force:true });
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
