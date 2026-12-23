import { browserOptions } from '../scripts/browser.mjs';
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const artifacts = path.join(root, '.test-artifacts');
await fs.mkdir(artifacts, {recursive:true});
const dir = await fs.mkdtemp(path.join(artifacts, 'resume-'));
const extension = path.join(dir, 'extension');
await fs.cp(path.join(root, 'extension'), extension, {recursive:true});
// Simulate a service worker losing a reply while a site is being enabled.
const background = path.join(extension, 'background.js');
await fs.writeFile(background, (await fs.readFile(background, 'utf8')).replace(
  "if (message.type === 'AD_CONTEXT') {",
  "if (message.type === 'AD_CONTEXT') { if (globalThis.dropReply) { globalThis.dropReply = false; reply(null); return; }"));
const context = await chromium.launchPersistentContext(path.join(dir,'profile'), {
  ...browserOptions(), headless:true, args:[`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
});
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  const hostname = 'resume.example.test';
  const mode = mode => worker.evaluate(({hostname,mode}) =>
    chrome.storage.local.set({preferences:{sites:{[hostname]:{mode}}}}), {hostname,mode});
  await context.route('https://resume.example.test/**', route => route.fulfill({contentType:'text/html',
    body:'<!doctype html><style>body,main{background:white!important;color:black}</style><main>Test</main>'}));
  await context.route('https://frame.example.test/**', route => route.fulfill({contentType:'text/html',
    body:'<!doctype html><main style="background:white!important">Frame</main>'}));
  await page.goto('https://' + hostname + '/');
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('iframe'), {src:'https://frame.example.test/'})));
  await page.frameLocator('iframe').locator('main').waitFor();
  const painted = async active => {
    for (const frame of page.frames()) await frame.waitForFunction(active => {
      const e = document.querySelector('main');
      return e.hasAttribute('data-ad-rendered') === active &&
        (getComputedStyle(e).backgroundColor === 'rgb(255, 255, 255)') === !active;
    }, active, {timeout:3500});
  };
  await painted(true);
  await mode('off'); await painted(false);
  await worker.evaluate(() => { globalThis.dropReply = true; });
  await mode('auto'); await painted(true);
  assert.equal(await worker.evaluate(() => globalThis.dropReply), false);
  await mode('off'); await painted(false);
  await mode('on'); await painted(true);
  console.log('PASS OFF -> Auto -> OFF -> ON despite interrupted worker messaging');
  await mode('off'); await painted(false);
  await page.evaluate(() => {
    const input = document.createElement('input');
    document.body.append(input); input.focus();
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    input.remove();
  });
  await mode('on'); await painted(true);
  console.log('PASS removed IME input does not block reactivation');
  await mode('off'); await painted(false);
  await mode('on'); await mode('off'); await mode('auto'); await painted(true);
  await page.evaluate(() => document.querySelector('main').outerHTML = '<main>Replacement</main>');
  await painted(true);
  assert.equal(await page.locator('main').textContent(), 'Replacement');
  console.log('PASS rapid switches resume observation of new content');
} finally { await context.close(); }
