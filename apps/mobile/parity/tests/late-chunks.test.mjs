import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { compareRecords } from '../lib/compare.mjs';
import { recordPage } from '../lib/page-record.mjs';

const SETTLE_MS = 100;
/** Several readings: long enough for two of them to be equal before the file arrives. */
const LATE_MS = 10 * SETTLE_MS;
const NEVER = null;

// As the site does: in idle time, once an answer of the API is here, one chunk after the other.
const MAIN = `
  const idle = () => new Promise((resolve) => requestIdleCallback(resolve));
  await fetch('/api/answer');
  await idle();
  await import('/chunk-A.js');
  await idle();
  await import('/chunk-B.js');`;

let browser;
let server;
let base;
before(async () => {
  browser = await chromium.launch();
  server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, base);
    // Each side says in its cookie which files are late, and by how much.
    const late = JSON.parse(
      decodeURIComponent(/late=([^;]+)/.exec(request.headers.cookie)?.[1] ?? '{}'),
    );
    const [type, body] =
      pathname === '/health/version'
        ? ['application/json', '{"commit":"a"}']
        : pathname === '/'
          ? [
              'text/html',
              `<main>page</main>${searchParams.get('tag') ?? ''}<script type="module" src="/main.js"></script>`,
            ]
          : pathname.endsWith('.css')
            ? ['text/css', '']
            : ['text/javascript', pathname === '/main.js' ? MAIN : ''];
    if (late[pathname] === NEVER) return;
    setTimeout(
      () => response.writeHead(200, { 'content-type': type }).end(body),
      late[pathname] ?? 0,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = new URL(`http://127.0.0.1:${server.address().port}`);
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
});

/** The record of one side. `late` has the delay of each file, in ms, and `tag` is markup that only this side has. */
async function side({ late = {}, tag = '', ...options } = {}) {
  const context = await browser.newContext();
  try {
    const value = encodeURIComponent(JSON.stringify(late));
    await context.addCookies([{ name: 'late', value, url: base.href }]);
    const page = await context.newPage();
    if (tag) {
      await page.route(base.href, (route) =>
        route.continue({ url: `${base.href}?tag=${encodeURIComponent(tag)}` }),
      );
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
