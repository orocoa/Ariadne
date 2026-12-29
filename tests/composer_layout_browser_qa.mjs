// Isolated browser context; no user data writes or model requests.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = process.env.ARIADNE_QA_URL || 'http://127.0.0.1:8000';
const out = `.cache/multimode-composer-20261110/${Date.now()}`;
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [1280, 1440]) for (const route of ['personal-understanding', 'job-overview']) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, reducedMotion: 'reduce' });
    const page = await context.newPage(), errors = [], posts = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
    await page.goto(`${base}/${route}.html`);
    const entry = page.getByRole('button', { name: '同意并进入对话' });
    if (await entry.isVisible()) await entry.click();
    await page.locator('.v1-composer-toolbar').waitFor({ state: 'visible' });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('main')).opacity === '1');
    const input = page.locator('.v1-conversation-form textarea');
    const geometry = await input.evaluate(element => ({ height: element.getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth > innerWidth }));
    assert.equal(geometry.height, 64); assert.equal(geometry.overflow, false);
    await input.fill('第一行文字\nSecond line');
    assert.equal(await input.evaluate(e => e.scrollHeight === e.clientHeight), true, 'two lines fit without scrolling');
    await input.fill(Array.from({length: 12}, (_, i) => `Line ${i + 1}`).join('\n'));
    assert.equal(await input.evaluate(e => e.getBoundingClientRect().height), 208, 'long input stops at the configured maximum');
    assert.equal(await input.evaluate(e => e.scrollHeight > e.clientHeight), true);
    await input.fill('');
    const controls = await page.evaluate(() => {
      const field = document.querySelector('.v1-composer-field').getBoundingClientRect(), text = document.querySelector('textarea').getBoundingClientRect();
      return [...document.querySelectorAll('.v1-attachment-add,.v1-model-trigger,.v1-composer-mode,.v1-conversation-form button[type=submit]')].every(e => {
        const r = e.getBoundingClientRect(); return r.top >= text.bottom && r.bottom <= field.bottom && r.left >= field.left && r.right <= field.right;
      });
    });
    assert.equal(controls, true, 'toolbar remains inside field below text');
    await page.screenshot({ path: `${out}/${route}-${width}.png` });
    assert.deepEqual(errors, []); assert.deepEqual(posts, []);
    results.push({ route, width, geometry, automaticInputSizing: true, controls, errors, posts });
    await context.close();
  }
  fs.writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2));
  console.log(out);
} finally { await browser.close(); }
