// Tests for retain-live-assets.mjs and for the image stage that runs it.
// Usage: node --test .github/scripts/retain-live-assets.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as rules from '../../apps/web/scripts/retained-assets.mjs';
// A namespace import, so a test of a missing export fails alone instead of the whole file.
import * as live from './retain-live-assets.mjs';

const { main, retainLive } = live;
const md5 = (text) => createHash('md5').update(text).digest('hex');
/** An sw.js the way Workbox injects its precache list: each entry with the md5 of the file (null when not given). */
const manifest = (entries) =>
  `self.__WB_MANIFEST;precacheAndRoute(${JSON.stringify(
    Object.entries(entries).map(([url, body]) => ({ revision: typeof body === 'string' ? md5(body) : null, url })),
  )});`;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function stage(dockerfile, name) {
  const start = dockerfile.search(new RegExp(`^FROM .* AS ${name}$`, 'm'));
  assert.ok(start >= 0, `the Dockerfile has the ${name} stage`);
  const next = dockerfile.slice(start + 1).search(/^FROM /m);
  return next < 0 ? dockerfile.slice(start) : dockerfile.slice(start, start + 1 + next);
}

describe('image', () => {
  const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8');
  const retained = stage(dockerfile, 'retained');

  test('keeps the hashed files of the build that is live while it is replaced', () => {
    // A continuous push keeps the VERSION of the last release, so the release retention alone skips exactly the build
    // an open tab is using (and never sees the previous continuous build).
    assert.match(retained, /^ARG RETAIN_LIVE_URL=https:\/\/\S+$/m);
    assert.match(retained, /^COPY \.github\/scripts\/retain-live-assets\.mjs \.\/retain-live-assets\.mjs$/m);
    const run = retained.slice(retained.indexOf('\nRUN '));
    assert.match(run, /node retain-live-assets\.mjs --url "\$RETAIN_LIVE_URL" --out \/retained --rules \.\/retained-assets\.mjs/);
    assert.match(run, /--seconds "\$RETAIN_LIVE_SECONDS"/, 'the total time budget is a build parameter');
  });

  test('redoes the retention for every commit, not only for a new sw.js', () => {
    // A frontend revert brings back an sw.js identical to an older build: keyed on it alone, the layer cache would reuse
    // the retention made while another build was live. Render passes its variables (RENDER_GIT_COMMIT) as build args.
    const arg = retained.search(/^ARG RENDER_GIT_COMMIT$/m);
    assert.ok(arg >= 0 && arg < retained.indexOf('\nRUN '), 'the commit is part of the cache key of the RUN that fetches');
  });

  test('refreshes the retained stage whenever the new build differs', () => {
    // VERSION does not change between continuous pushes; the new build's sw.js does, so the layer cache cannot keep a
    // stale copy of what was live.
    const copy = retained.indexOf('COPY --from=web /src/apps/web/dist/web/browser/sw.js');
    assert.ok(copy >= 0, 'the stage copies the new sw.js as its cache key');
    assert.ok(copy < retained.indexOf('\nRUN '), 'before the RUN that fetches');
  });

  test('the build context includes the script', () => {
    const ignore = readFileSync(join(root, '.dockerignore'), 'utf8').split(/\r?\n/);
    const excluded = ignore.indexOf('.github');
    const included = ignore.indexOf('!.github/scripts/retain-live-assets.mjs');
    assert.ok(excluded >= 0 && included > excluded, 'the exception comes after the .github exclusion');
  });
});

describe('liveManifest', () => {
  test('reads the precache list with its revisions and keeps only root hashed files', () => {
    const a = md5('a');
    const sw =
      `self.__WB_MANIFEST=[{"revision":null,"url":"chunk-AbC_12-z.js"},{"revision":"${a}","url":"main-ABCD1234.js"},` +
      `{"url":"styles-ZZZZ9999.css","revision":"${a}"},{"revision":"1","url":"polyfills-ABCD1234.js"},` +
      `{"url":"compras/chunk-AAAAAAAA.js"},{"url":"index.html"},{"url":"icons/x.png"},{"url":"chunk-short.js"},` +
      `{"url":"main-abcd1234.js"},{"revision":"${a}","url":"chunk-AbC_12-z.js"}]`;
    assert.deepEqual(live.liveManifest(sw, rules.HASHED_ASSET, 10), [
      { name: 'chunk-AbC_12-z.js', revision: null },
      { name: 'main-ABCD1234.js', revision: a },
      { name: 'styles-ZZZZ9999.css', revision: a },
      { name: 'polyfills-ABCD1234.js', revision: null },
    ]);
  });

  test('stops extracting names once the file cap is reached', () => {
    // A manifest within the byte ceiling can still list far more names than the cap; none past it is even looked at.
    const entries = Object.fromEntries(
      Array.from({ length: 8000 }, (_, i) => [`chunk-${String(i).padStart(8, '0')}.js`, `export const n = ${i};`]),
    );
    let looked = 0;
    const counting = { test: (name) => (looked++, rules.HASHED_ASSET.test(name)) };
    const names = live.liveManifest(manifest(entries), counting, rules.MAX_FILES);
    assert.equal(names.length, rules.MAX_FILES);
    assert.ok(looked <= rules.MAX_FILES, `${looked} names checked for a cap of ${rules.MAX_FILES}`);
  });
});

/** A fetch in memory: path -> Response factory; 404 for anything else. Records every body it handed out. */
function memoryFetch(routes) {
  const impl = async (url) => {
    const make = routes[new URL(url).pathname];
    return make ? make() : new Response('{}', { status: 404, headers: { 'content-type': 'application/problem+json' } });
  };
  return impl;
}
const js = (body, init = {}) => () =>
  new Response(body, { status: 200, ...init, headers: { 'content-type': 'text/javascript', ...init.headers } });

/** A fake live site: fixed answers ([type, body, status]) and, for any other path, the fallback handler (404 by default). */
async function serve(files, fallback = (request, response) => response.writeHead(404, { 'content-type': 'application/problem+json' }).end('{}')) {
  const server = createServer((request, response) => {
    const file = files[request.url];
    if (!file) return fallback(request, response);
    response.writeHead(file[2] ?? 200, { 'content-type': file[0] }).end(file[1]);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) };
}

describe('retainLive', () => {
  const files = {
    '/sw.js': ['application/javascript', manifest({ 'chunk-AAAAAAAA.js': 'export const a = 1;', 'chunk-BBBBBBBB.js': 'b', 'chunk-CCCCCCCC.js': 'c', 'main-DDDDDDDD.js': 'console.log(1);' })],
    '/chunk-AAAAAAAA.js': ['application/javascript', 'export const a = 1;'],
    '/chunk-BBBBBBBB.js': ['text/html', '<!doctype html><app-root></app-root>'],
    '/main-DDDDDDDD.js': ['text/javascript', 'console.log(1);'],
  };
  let server;
  let url;
  const work = mkdtempSync(join(tmpdir(), 'retain-live-test-'));

  before(async () => {
    server = createServer((request, response) => {
      const file = files[request.url];
      if (!file) {
        response.writeHead(404, { 'content-type': 'application/problem+json' }).end('{}');
        return;
      }
      response.writeHead(200, { 'content-type': file[0] }).end(file[1]);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server.close();
    rmSync(work, { recursive: true, force: true });
  });

  test('copies what the live build serves, skipping missing files and html fallbacks', async () => {
    const out = join(work, 'live');
    const logs = [];
    const result = await retainLive({ url, outDir: out, rules, log: (line) => logs.push(line) });
    assert.deepEqual(readdirSync(out).sort(), ['chunk-AAAAAAAA.js', 'main-DDDDDDDD.js']);
    assert.equal(readFileSync(join(out, 'chunk-AAAAAAAA.js'), 'utf8'), 'export const a = 1;');
    assert.equal(result.files, 2);
    assert.equal(result.ok, false, 'a file the live build lists but does not serve is reported');
    assert.ok(logs.some((line) => line.startsWith('AVISO') && line.includes('chunk-BBBBBBBB.js')));
    assert.ok(logs.some((line) => line.startsWith('AVISO') && line.includes('chunk-CCCCCCCC.js')));
  });

  test('never fails the build when the live site is unreachable', async () => {
    const logs = [];
    const code = await main(['--url', 'http://127.0.0.1:9', '--out', join(work, 'down'), '--rules', join(root, 'apps/web/scripts/retained-assets.mjs')], {
      log: (line) => logs.push(line),
    });
    assert.equal(code, 0);
    assert.ok(logs.some((line) => line.startsWith('AVISO')));
  });

  test('refuses partial, empty and mistyped answers', async () => {
    const site = await serve({
      '/sw.js': ['text/javascript', manifest({ 'chunk-EEEEEEEE.js': 'export const e = 1;', 'chunk-FFFFFFFF.js': 'f', 'chunk-GGGGGGGG.js': 'export const g = 1;', 'chunk-IIIIIIII.js': '', 'styles-HHHHHHHH.css': 'a{}' })],
      '/chunk-EEEEEEEE.js': ['application/javascript', 'export const e =', 206],
      '/chunk-FFFFFFFF.js': ['application/javascript', '', 204],
      '/chunk-GGGGGGGG.js': ['text/plain', 'export const g = 1;'],
      '/chunk-IIIIIIII.js': ['text/javascript', ''],
      '/styles-HHHHHHHH.css': ['text/css; charset=utf-8', 'a{}'],
    });
    const out = join(work, 'strict');
    const logs = [];
    const result = await retainLive({ url: site.url, outDir: out, rules, log: (line) => logs.push(line) }).finally(site.close);
    assert.deepEqual(readdirSync(out), ['styles-HHHHHHHH.css'], 'an immutable url must never serve a cut or empty file');
    assert.equal(result.files, 1);
    for (const name of ['EEEEEEEE', 'FFFFFFFF', 'GGGGGGGG', 'IIIIIIII']) {
      assert.ok(logs.some((line) => line.startsWith('AVISO') && line.includes(`chunk-${name}.js`)), name);
    }
  });

  test('does not keep a body cut before its Content-Length', async () => {
    const site = await serve({ '/sw.js': ['text/javascript', manifest({ 'chunk-AAAAAAAA.js': 'export const a = 1;' })] }, (request, response) => {
      response.writeHead(200, { 'content-type': 'text/javascript', 'content-length': '100' });
      response.write('export const a =');
      setTimeout(() => response.destroy(), 20);
    });
    const out = join(work, 'cut');
    const result = await retainLive({ url: site.url, outDir: out, rules, log: () => {} }).finally(site.close);
    assert.equal(result.files, 0);
    assert.deepEqual(readdirSync(out), []);
  });

  test('stops reading an answer as soon as it passes the byte ceiling', async () => {
    let sent = 0;
    const site = await serve({ '/sw.js': ['text/javascript', manifest({ 'chunk-AAAAAAAA.js': 'x'.repeat(100 * 1024) })] }, (request, response) => {
      // No Content-Length: the ceiling has to hold while the body streams in.
      response.writeHead(200, { 'content-type': 'text/javascript' });
      const timer = setInterval(() => {
        if (response.destroyed || sent >= 100 * 1024) return clearInterval(timer), response.end();
        response.write('x'.repeat(1024));
        sent += 1024;
      }, 5);
      response.on('close', () => clearInterval(timer));
    });
    const out = join(work, 'ceiling');
    const result = await retainLive({ url: site.url, outDir: out, rules: { ...rules, MAX_ARCHIVE_BYTES: 4096 }, log: () => {} }).finally(site.close);
    assert.equal(result.files, 0);
    assert.ok(sent < 50 * 1024, `stopped reading early (${sent} bytes sent)`);
  });

  test('gives up when the total time budget is spent', { timeout: 10_000 }, async () => {
    const names = ['AAAAAAAA', 'BBBBBBBB', 'CCCCCCCC', 'DDDDDDDD'].map((name) => `chunk-${name}.js`);
    // The live site serves the manifest, then stops answering.
    const site = await serve({ '/sw.js': ['text/javascript', manifest(Object.fromEntries(names.map((name) => [name, name])))] }, () => {});
    const logs = [];
    const started = Date.now();
    const result = await retainLive({ url: site.url, outDir: join(work, 'stalled'), rules, budgetMs: 1000, log: (line) => logs.push(line) }).finally(site.close);
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
    assert.equal(result.files, 0);
    assert.ok(logs.some((line) => line.startsWith('AVISO') && /time budget/.test(line)));
  });

  test('refuses a complete 200 answer that does not match its manifest revision', async () => {
    // A body cut short without Content-Length ends normally: only the revision tells it apart from the real module.
    const module = 'export const a = 1;\nx;\n';
    const fetched = [];
    const fetchImpl = async (url) => (fetched.push(new URL(url).pathname), memoryFetch(routes)(url));
    const routes = {
      '/sw.js': js(manifest({ 'chunk-AAAAAAAA.js': module, 'chunk-BBBBBBBB.js': null, 'chunk-CCCCCCCC.js': 'a{}' })),
      '/chunk-AAAAAAAA.js': js(module.slice(0, 17)),
      '/chunk-BBBBBBBB.js': js('export const b = 1;'),
      '/chunk-CCCCCCCC.js': js('a{}'),
    };
    const out = join(work, 'revision');
    const logs = [];
    const result = await retainLive({ url: 'https://live.test', outDir: out, rules, fetchImpl, log: (line) => logs.push(line) });
    assert.deepEqual(readdirSync(out), ['chunk-CCCCCCCC.js'], 'only the file that matches its revision is kept');
    assert.equal(result.files, 1);
    assert.ok(logs.some((line) => line.startsWith('AVISO') && line.includes('chunk-AAAAAAAA.js') && /revision/.test(line)));
    assert.ok(!fetched.includes('/chunk-BBBBBBBB.js'), 'a file the manifest gives no revision for is not even fetched');
    assert.ok(logs.some((line) => line.startsWith('AVISO') && /without a revision/.test(line)));
  });

  test('leaves nothing at the final path when the disk write fails', async () => {
    const module = 'export const a = 1;\nx;\n';
    const fetchImpl = memoryFetch({ '/sw.js': js(manifest({ 'chunk-AAAAAAAA.js': module })), '/chunk-AAAAAAAA.js': js(module) });
    let writes = 0;
    // The disk takes 5 of the 23 bytes, then fills up.
    const writeFile = (path, data, options) => {
      writes++;
      writeFileSync(path, data.subarray(0, 5), options);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    const out = join(work, 'enospc');
    const result = await retainLive({ url: 'https://live.test', outDir: out, rules, fetchImpl, writeFile, log: () => {} });
    assert.equal(writes, 1, 'the write went through the given writer');
    assert.equal(result.files, 0);
    assert.deepEqual(readdirSync(out), [], 'no partial file, final or temporary, reaches the image');
  });

  test('cancels every body it refuses on headers', async () => {
    let cancelled = 0;
    const open = (status, type) => () =>
      new Response(new ReadableStream({ pull() {}, cancel() { cancelled++; } }), { status, headers: { 'content-type': type } });
    const names = { 'chunk-AAAAAAAA.js': 'a', 'chunk-BBBBBBBB.js': 'b', 'chunk-CCCCCCCC.js': 'c' };
    const fetchImpl = memoryFetch({
      '/sw.js': js(manifest(names)),
      '/chunk-AAAAAAAA.js': open(404, 'application/problem+json'),
      '/chunk-BBBBBBBB.js': open(200, 'text/html'),
      '/chunk-CCCCCCCC.js': open(200, 'text/html'),
    });
    const result = await retainLive({ url: 'https://live.test', outDir: join(work, 'cancel'), rules, fetchImpl, log: () => {} });
    assert.equal(result.files, 0);
    assert.equal(cancelled, 3, 'no refused answer keeps its connection busy');
  });

  test('an empty url turns it off', async () => {
    const logs = [];
    const code = await main(['--url', '', '--out', join(work, 'off'), '--rules', join(root, 'apps/web/scripts/retained-assets.mjs')], {
      log: (line) => logs.push(line),
    });
    assert.equal(code, 0);
    assert.ok(logs.some((line) => /live retention off/i.test(line)));
  });
});
