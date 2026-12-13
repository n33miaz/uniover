// Tests for retain-live-assets.mjs and for the image stage that runs it.
// Usage: node --test .github/scripts/retain-live-assets.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HASHED_ASSET } from '../../apps/web/scripts/retained-assets.mjs';
import { liveHashedNames, main, retainLive } from './retain-live-assets.mjs';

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

describe('liveHashedNames', () => {
  test('reads the precache list and keeps only root hashed files', () => {
    const sw =
      'self.__WB_MANIFEST=[{"revision":null,"url":"chunk-AbC_12-z.js"},{"revision":"1","url":"main-ABCD1234.js"},' +
      '{"revision":"2","url":"styles-ZZZZ9999.css"},{"url":"compras/chunk-AAAAAAAA.js"},{"url":"index.html"},' +
      '{"url":"icons/x.png"},{"url":"chunk-short.js"},{"url":"main-abcd1234.js"},{"url":"chunk-AbC_12-z.js"}]';
    assert.deepEqual(liveHashedNames(sw, HASHED_ASSET), [
      'chunk-AbC_12-z.js',
      'main-ABCD1234.js',
      'styles-ZZZZ9999.css',
    ]);
  });
});

describe('retainLive', () => {
  const files = {
    '/sw.js': ['application/javascript', '["chunk-AAAAAAAA.js","chunk-BBBBBBBB.js","chunk-CCCCCCCC.js","main-DDDDDDDD.js"]'],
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
    const result = await retainLive({ url, outDir: out, hashedAsset: HASHED_ASSET, log: (line) => logs.push(line) });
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

  test('an empty url turns it off', async () => {
    const logs = [];
    const code = await main(['--url', '', '--out', join(work, 'off'), '--rules', join(root, 'apps/web/scripts/retained-assets.mjs')], {
      log: (line) => logs.push(line),
    });
    assert.equal(code, 0);
    assert.ok(logs.some((line) => /live retention off/i.test(line)));
  });
});
