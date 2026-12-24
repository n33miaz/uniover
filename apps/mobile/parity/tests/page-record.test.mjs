import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { readSettledPage } from '../lib/page-record.mjs';

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser?.close());

async function read(style) {
  const page = await browser.newPage();
  await page.setContent(`
    <style>@keyframes turn { to { rotate: 1turn } } p { animation: turn ${style} }</style>
    <p class="moving">text</p>
    <script>
      const text = document.querySelector('p');
      text.addEventListener('animationend', () => (text.className = 'still'));
    </script>`);
  const { dom } = await readSettledPage(page, { settleMs: 100, timeoutMs: 5_000 });
  return dom.at(-1);
}

test('an animation that ends is waited for', async () => {
  assert.match(await read('1s'), /\.still/);
});

test('an animation in a loop does not hold the reading', async () => {
  assert.match(await read('1s infinite'), /\.moving/);
});
