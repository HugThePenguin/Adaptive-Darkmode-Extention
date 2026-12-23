import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { browserOptions } from '../scripts/browser.mjs';
import '../extension/core.js';

const C = globalThis.ADCore;
const root = path.resolve(import.meta.dirname, '..');
const extension = path.join(root, 'extension');
const profile = await fs.mkdtemp(path.join(root, '.test-artifacts', 'surface-contrast-'));
const browser = await chromium.launchPersistentContext(profile, {
  ...browserOptions(), headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
});
try {
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  const settings = mode => worker.evaluate(mode => {
    return chrome.storage.local.set({ preferences: { global: { mode, contrast: 7 } } });
  }, mode);
  const url = 'https://surface-contrast.example.test/';
  await browser.route(url, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <style>
      body { background: #fafafa; color: #171717 }
      section { width: 360px; background: #fff; border: 1px solid #ddd; padding: 12px; margin: 12px }
      .toolbar { background: #f2f2f2; border-bottom: 1px solid #ddd; padding: 6px }
      #row { background: #fff; border-bottom: 1px solid #ddd; padding: 8px }
      #row-muted { background: rgba(0, 0, 0, .06); padding: 8px }
      #tag { display: inline-block; background: #d6a3df; color: #48114f; padding: 4px }
      #switch { padding: 0; margin-left: 12px; width: 40px; height: 20px;
        border: 1px solid #616161; border-radius: 10px; background: transparent; vertical-align: middle }
      #switch::before { content: ''; display: block; margin: 2px; width: 14px; height: 14px;
        border-radius: 50%; background: #616161 }
      #switch[aria-checked=true] { background: #0650a4; border-color: #0650a4 }
      #switch[aria-checked=true]::before { background: white; margin-left: auto }
      #switch:focus-visible { outline: 2px solid #164e8e; outline-offset: 2px }
      #ring { background: #fff; color: #111; border: 0; box-shadow: inset 0 0 0 1px #616161 }
    </style>
    <section id="settings"><span>アイテム インサイトを許可する</span><button id="switch" role="switch"
      aria-label="アイテム インサイトを許可する" aria-checked="false"></button>
      <button id="ring">保存</button></section>
    <section><header id="header" class="toolbar">今週</header>
      <div id="row"><span id="tag">就</span> 就職課からのお知らせ</div>
      <div id="row-muted">半透明の背景がある行</div></section>
    <script>document.querySelector('#switch').onclick = e => {
      const button = e.currentTarget;
      button.setAttribute('aria-checked', button.getAttribute('aria-checked') === 'false');
    };</script>` }));
  await settings('off');
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(250, 250, 250)');
  const styles = () => page.evaluate(() => {
    const style = (selector, pseudo) => {
      const s = getComputedStyle(document.querySelector(selector), pseudo);
      return { bg: s.backgroundColor, fg: s.color, border: s.borderBottomColor, shadow: s.boxShadow, outline: s.outlineColor };
    };
    return {
      header: style('#header'), row: style('#row'), mutedRow: style('#row-muted'), tag: style('#tag'), panel: style('#settings'),
      toggle: style('#switch'), knob: style('#switch', '::before'), ring: style('#ring')
    };
  });
  const off = await styles();
  await settings('on');
  await page.waitForFunction(() => document.querySelector('#row').style.getPropertyPriority('background-color') === 'important');
  const on = await styles();
  const ratio = (a, b) => C.contrast(C.parse(a), C.parse(b));
  assert.ok(ratio(on.header.bg, on.row.bg) > 1.19, 'Pale gray header merged with white rows');
  const translucent = C.parse(on.mutedRow.bg), rowBg = C.parse(on.row.bg);
  assert.equal(translucent[3], .06);
  assert.ok(C.contrast(translucent, rowBg) >= 1.17, 'The translucent row merged with the white row');
  assert.ok(C.contrast(C.parse(on.mutedRow.fg), C.blend(translucent, rowBg)) >= 7);
  assert.ok(C.luminance(C.parse(on.row.bg)) < .08, 'The row remained light');
  assert.ok(ratio(on.toggle.border, on.panel.bg) >= 2.9, 'Transparent switch track lost its border');
  assert.ok(ratio(on.knob.bg, on.panel.bg) >= 2.3, `Switch knob merged with the panel: ${on.knob.bg} on ${on.panel.bg}`);
  assert.ok(ratio(on.ring.shadow.match(/rgba?\([^)]*\)/)[0], on.ring.bg) >= 2.9, 'Inset button outline became invisible');
  const tag = C.parse(on.tag.bg);
  assert.ok(tag[2] > tag[1] + 6 && tag[0] > tag[1] + 6, 'Purple tag became gray');
  for (const item of [on.header, on.row, on.tag, on.ring]) {
    assert.ok(ratio(item.fg, item.bg) >= 7, JSON.stringify(item));
  }
  console.log('PASS sections, tinted markers, switch track and inset button outlines remain distinct');

  await page.keyboard.press('Tab');
  await page.waitForFunction(() => {
    const s = getComputedStyle(document.querySelector('#switch'));
    return s.outlineStyle === 'solid' && s.outlineColor !== 'rgb(22, 78, 142)';
  });
  assert.ok(ratio((await styles()).toggle.outline, on.panel.bg) >= 2.9);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => {
    const toggle = document.querySelector('#switch');
    return toggle.getAttribute('aria-checked') === 'true' && toggle.style.backgroundColor !== 'rgba(0, 0, 0, 0)';
  });
  const checked = await styles();
  assert.ok(ratio(checked.toggle.bg, on.panel.bg) >= 1.4);
  assert.ok(ratio(checked.knob.bg, checked.toggle.bg) >= 1.4);
  console.log('PASS keyboard focus and checked state remain visible');

  await page.locator('#switch').evaluate(e => { e.click(); e.blur(); });
  await settings('off');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#row')).backgroundColor === 'rgb(255, 255, 255)');
  assert.deepEqual(await styles(), off);
  console.log('PASS OFF restores original tones and control outlines');
} finally {
  await browser.close();
}
