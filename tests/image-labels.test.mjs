import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { browserOptions } from '../scripts/browser.mjs';

const root = path.resolve(import.meta.dirname, '..');
const extension = path.join(root, 'extension');
const profile = await fs.mkdtemp(path.join(root, '.test-artifacts', 'image-labels-'));
const context = await chromium.launchPersistentContext(profile, {
  ...browserOptions(), headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
});
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const prefs = global => worker.evaluate(global => chrome.storage.local.set({ preferences: { global } }), global);
  const sprite = '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="44"><rect width="520" height="44" fill="#ffd456"/><text x="3" y="24" font-size="12">Best Seller</text></svg>';
  const photo = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#fff"/></svg>';
  const origin = 'https://image-labels.example.test';
  const html = `<!doctype html><style>
    body { background: white; color: #111 }
    article { width: 300px; background: white }
    .photo { position: relative }
    .photo img { display: block }
    #bestseller { position: absolute; top: 0; left: 0; width: 70px; height: 44px;
      background: url('/sprite.svg') no-repeat; text-indent: -9999px; overflow: hidden }
    #points::before { content: ''; position: absolute; top: 0; left: 170px; width: 70px; height: 44px;
      background: url('/sprite.svg') -85px 0 no-repeat }
    #rate { position: absolute; top: 8px; right: 62px; background: #ffd456; color: #251500; text-shadow: 0 1px white }
    [data-rimg-canvas] { position: absolute; inset: 0; pointer-events: none }
    .photo img[data-rimg="loading"] ~ [data-rimg-canvas] { animation: shimmer-background .18s alternate infinite }
    @keyframes shimmer-background { from { background-color: #ededed } to { background-color: #f6f6f6 } }
    #photo-caption { background: url('/photo.svg') no-repeat; color: #191919; width: 240px; height: 140px }
    #clip { background: linear-gradient(90deg, red, gold); background-clip: text; color: transparent }
    #decor { width: 300px; height: 30px; background: white url('/sprite.svg') repeat-x }
  </style>
  <article><div class="photo"><img src="/photo.svg" alt=""><span id="bestseller">Best Seller</span>
    <span id="points"><span id="rate">10%</span></span><div data-rimg-canvas></div></div><p id="title">普通の商品名</p></article>
  <div id="photo-caption"><span>写真の上の説明</span></div><div id="clip">画像に重ねる文字</div><div id="decor"></div>`;
  await context.route(`${origin}/**`, route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('.svg')) {
      return route.fulfill({ contentType: 'image/svg+xml', body: url.pathname === '/sprite.svg' ? sprite : photo });
    }
    return route.fulfill({ contentType: 'text/html', body: html });
  });
  const page = await context.newPage();
  await prefs({ mode: 'off' });
  await page.goto(origin);
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)');
  const appearance = () => page.evaluate(() => {
    return [['#bestseller'], ['#points', '::before'], ['#rate'], ['#photo-caption span'], ['#clip']].map(([selector, pseudo]) => {
      const style = getComputedStyle(document.querySelector(selector), pseudo);
      return [style.backgroundImage, style.backgroundColor, style.color, style.webkitTextFillColor, style.textShadow];
    });
  });
  const original = await appearance();
  await prefs({ mode: 'on' });
  // Once the shared sprite loads, the wide decorative strip should be removed.
  await page.waitForFunction(() => document.querySelector('#decor').style.backgroundImage === 'none');
  assert.deepEqual(await appearance(), original);
  assert.notEqual(await page.locator('article').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(255, 255, 255)');
  console.log('PASS image replacement, pseudo sprite, photo captions and clipped text retain their original styling');

  await page.evaluate(() => {
    document.querySelector('.photo img').setAttribute('data-rimg', 'loading');
    window.shimmerSamples = [];
    function sample() {
      const placeholder = document.querySelector('[data-rimg-canvas]');
      window.shimmerSamples.push(getComputedStyle(placeholder).backgroundColor);
      if (window.shimmerSamples.length < 32) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.waitForFunction(() => window.shimmerSamples.length === 32);
  const shimmerSamples = await page.evaluate(() => window.shimmerSamples);
  assert.ok(shimmerSamples.every(bg => /^rgba\(0, 0, 0, 0\)$/.test(bg)), JSON.stringify(shimmerSamples));
  await page.locator('.photo img').evaluate(e => e.removeAttribute('data-rimg'));
  assert.deepEqual(await appearance(), original);
  console.log('PASS image loading animation cannot flash its original light background');

  await page.evaluate(() => {
    const badge = document.querySelector('#bestseller');
    const replacement = document.createElement('span');
    replacement.id = badge.id;
    replacement.textContent = badge.textContent;
    badge.replaceWith(replacement);
  });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#bestseller')).backgroundImage.includes('/sprite.svg'));
  assert.deepEqual(await appearance(), original);
  console.log('PASS a dynamically replaced label keeps the image');

  await prefs({ mode: 'on', suppressImages: true });
  await page.waitForFunction(() => document.querySelector('#photo-caption').style.backgroundImage === 'none');
  assert.deepEqual((await appearance()).slice(0, 3), original.slice(0, 3));
  await prefs({ mode: 'off' });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('article')).backgroundColor === 'rgb(255, 255, 255)');
  assert.deepEqual(await appearance(), original);
  console.log('PASS explicit background suppression retains labels and OFF restores the rest');
} finally {
  await context.close();
}
