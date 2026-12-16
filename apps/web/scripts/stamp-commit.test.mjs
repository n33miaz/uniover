import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { stampHtml } from './stamp-commit.mjs';

const html = '<html><head><title>x</title></head><body></body></html>';
const sha = '63addf891a2b3c4d5e6f708192a3b4c5d6e7f809';
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('carries the short form of the commit passed to the build', () => {
  assert.match(stampHtml(html, sha), /<meta name="uniover-commit" content="63addf8"><\/head>/);
});

test('replaces a previous stamp instead of adding another', () => {
  const twice = stampHtml(stampHtml(html, sha), 'abcdef0123');
  assert.deepEqual(twice.match(/uniover-commit" content="[^"]*/g), [
    'uniover-commit" content="abcdef0',
  ]);
});

test('leaves the page alone without a usable commit', () => {
  for (const value of [undefined, '', 'unknown', '"><script>'])
    assert.equal(stampHtml(html, value), html);
});

test('the npm build stamps before the service worker hashes the page', () => {
  const { scripts } = JSON.parse(read('../package.json'));
  assert.match(scripts.build, /stamp-commit\.mjs && node scripts\/build-sw\.mjs$/);
});

test('the image stamps the commit and rebuilds the service worker, after the cached build', () => {
  const dockerfile = read('../../../Dockerfile');
  const build = dockerfile.search(/^RUN npm run build$/m);
  const arg = dockerfile.search(/^ARG RENDER_GIT_COMMIT$/m);
  const stamp = dockerfile.indexOf('node scripts/stamp-commit.mjs && node scripts/build-sw.mjs');
  const nextStage = dockerfile.search(/^FROM .* AS retained$/m);
  assert.ok(build >= 0 && build < arg && arg < stamp && stamp < nextStage);
});
