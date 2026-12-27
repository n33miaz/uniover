import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { compareRecords } from '../lib/compare.mjs';
import { recordPage } from '../lib/page-record.mjs';
import { SCREENS } from '../lib/screens.mjs';

const SETTLE_MS = 100;

// As the site does: the notice comes with the saved video and leaves by itself, `notice` ms later.
// The endless color keeps the page drawing: Chromium may give no idle time to one that has nothing to draw.
const videos = (notice) => `<style>
  @keyframes tint { to { color: gray } }
  label { animation: tint 1s infinite }
</style>
<main>
  <label>Link do vídeo <input></label><button>Salvar</button>
</main>
<script>
  document.querySelector('button').onclick = () => {
    document.querySelector('main').insertAdjacentHTML(
      'afterbegin',
      '<p class="notice ok ui-notice" role="status">Salvo</p><div class="item-card">video</div>',
    );
    setTimeout(() => document.querySelector('.notice').remove(), ${notice});
  };
</script>`;
// On one side the notice lasts for several readings, and on the other it is gone before the first.
const PAGES = { '/lasting': videos(20 * SETTLE_MS), '/gone': videos(0) };

let browser;
let server;
let base;
before(async () => {
  browser = await chromium.launch();
  server = createServer((request, response) => {
    if (request.url === '/health/version') return response.end('{"commit":"a"}');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(PAGES[request.url]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = new URL(`http://127.0.0.1:${server.address().port}`);
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function side(path) {
  const page = await browser.newPage();
  try {
    const screen = { ...SCREENS.videos, name: 'videos', path };
    const record = await recordPage(page, base, screen, {
      settleMs: SETTLE_MS,
      timeoutMs: 10_000,
    });
    // The address only says how long the notice lasts here.
    return { ...record, path: '/videos' };
  } finally {
    await page.close();
  }
}

test('the notice of a saved video, gone by itself, is no difference', async () => {
  const [web, app] = await Promise.all([side('/lasting'), side('/gone')]);
  assert.deepEqual(compareRecords(web, app), []);
});
