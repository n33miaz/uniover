import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { compareRecords } from '../lib/compare.mjs';
import { pairSides, recordPage } from '../lib/page-record.mjs';

const SETTLE_MS = 100;
/** Several readings: long enough for two of them to be equal before the file arrives. */
const LATE_MS = 10 * SETTLE_MS;
const NEVER = null;

// As the site does: in idle time, once an answer of the API is here, one chunk after the other.
// \`answersAfter\` stands for an answer that is no request and takes no idle time, such as one of the app itself.
const MAIN = `
  if (window.answersAfter !== undefined) {
    setTimeout(() => import('/notice.js'), window.answersAfter);
  }
  const idle = () => new Promise((resolve) => requestIdleCallback(resolve));
  await fetch('/api/answer');
  await idle();
  await import('/chunk-A.js');
  await idle();
  await import('/chunk-B.js');`;

const HTML = '<main>page</main><script type="module" src="/main.js"></script>';
const FILES = {
  '/': ['text/html', HTML],
  '/main.js': ['text/javascript', MAIN],
  '/health/version': ['application/json', '{"commit":"a"}'],
};

let browser;
let server;
let base;
before(async () => {
  browser = await chromium.launch();
  server = createServer((request, response) => {
    const [type, body] =
      FILES[request.url] ??
      (request.url.endsWith('.css') ? ['text/css', ''] : ['text/javascript', '']);
    response.writeHead(200, { 'content-type': type }).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = new URL(`http://127.0.0.1:${server.address().port}`);
});
after(async () => {
  await browser?.close();
  server?.close();
});

/** The record of one side. `late` has the delay of each file, in ms, and `tag` is markup that only this side has. */
async function side({ late = {}, tag = '', answersAfter, ...options } = {}) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    if (answersAfter !== undefined) {
      await page.addInitScript((delay) => (window.answersAfter = delay), answersAfter);
    }
    for (const [path, delay] of Object.entries(late)) {
      await page.route(`**${path}`, async (route) => {
        if (delay === NEVER) return;
        await setTimeout(delay);
        await route.continue();
      });
    }
    if (tag) {
      const body = tag + HTML;
      await page.route(base.href, (route) => route.fulfill({ contentType: 'text/html', body }));
    }
    const timing = { settleMs: SETTLE_MS, timeoutMs: 10_000, ...options };
    return await recordPage(page, base, { name: 'home', path: '/' }, timing);
  } finally {
    await context.close();
  }
}

for (const path of ['/chunk-A.js', '/chunk-B.js', '/api/answer']) {
  test(`chunks that arrive after two equal readings are no difference: ${path} is late`, async () => {
    const [web, app] = await Promise.all([side(), side({ late: { [path]: LATE_MS } })]);
    assert.deepEqual(web.assets, ['/chunk-A.js', '/chunk-B.js', '/main.js']);
    assert.deepEqual(compareRecords(web, app), []);
  });
}

for (const [name, tag, path] of [
  ['script tag', '<script src="/extra.js"></script>', '/extra.js'],
  ['stylesheet', '<link rel="stylesheet" href="/extra.css">', '/extra.css'],
]) {
  test(`a ${name} on one side only still fails`, async () => {
    const [web, app] = await Promise.all([side(), side({ tag })]);
    assert.deepEqual(compareRecords(web, app), [{ field: 'assets', lines: [`+ ${path}`] }]);
  });
}

/** Both sides of one page, as the run reads them: each one knows which files the other has. */
function both(web, app) {
  const [webPartner, appPartner] = pairSides();
  return Promise.all([
    side({ ...web, partner: webPartner }),
    side({ ...app, partner: appPartner }),
  ]);
}

for (const late of ['app', 'web']) {
  test(`a file asked for after the page is still is no difference: the ${late} is late`, async () => {
    const delays = { web: 0, app: 0, [late]: LATE_MS };
    const [web, app] = await both({ answersAfter: delays.web }, { answersAfter: delays.app });
    assert.ok(web.assets.includes('/notice.js'));
    assert.deepEqual(compareRecords(web, app), []);
  });
}

test('a file that one side never asks for still fails', async () => {
  const [web, app] = await both({ answersAfter: 0, loadsMs: 500 }, { loadsMs: 500 });
  assert.deepEqual(compareRecords(web, app), [{ field: 'assets', lines: ['- /notice.js'] }]);
});

test('above the limit of time the reading fails and names what was still loading', async () => {
  await assert.rejects(side({ late: { '/chunk-B.js': NEVER }, loadsMs: 500 }), (error) => {
    assert.match(error.message, /still loading after 500 ms.*\/chunk-B\.js/s);
    assert.doesNotMatch(error.message, /chunk-A/);
    return true;
  });
});

test('--loads-ms is read and checked', () => {
  const run = fileURLToPath(new URL('../run.mjs', import.meta.url));
  const { status, stderr } = spawnSync(process.execPath, [run, '--loads-ms', 'many'], {
    encoding: 'utf8',
  });
  assert.equal(status, 1);
  assert.match(stderr, /--loads-ms must be a number, zero or more/);
});
