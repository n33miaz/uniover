import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkLinkPreviews, SNAPSHOT } from './link-previews.mjs';

const webRoot = fileURLToPath(new URL('..', import.meta.url));

/** A cópia só do que a conferência lê, para cada caso estragar a sua. */
function copy() {
  const root = mkdtempSync(join(tmpdir(), 'link-previews-'));
  for (const path of ['design/icons', 'public/previews', SNAPSHOT]) {
    cpSync(join(webRoot, path), join(root, path), { recursive: true });
  }
  return root;
}

const pictures = (root) => readdirSync(join(root, 'public', 'previews'));

test('the pictures of the repository are up to date', () => {
  assert.deepEqual(checkLinkPreviews(webRoot), []);
  assert.equal(pictures(webRoot).length, 6);
});

test('a mark that changed without new pictures is reported', () => {
  const root = copy();
  const mark = join(root, 'design', 'icons', 'tv.svg');
  writeFileSync(mark, readFileSync(mark, 'utf8').replace('rx="42"', 'rx="10"'));
  assert.match(checkLinkPreviews(root).join('\n'), /^tv: /);
});

test('a picture whose content does not match its address is reported', () => {
  const root = copy();
  const name = pictures(root).find((file) => file.startsWith('pc-'));
  const path = join(root, 'public', 'previews', name);
  writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from('x')]));
  assert.match(checkLinkPreviews(root).join('\n'), /^pc: /);
});

test('a leftover picture is reported', () => {
  const root = copy();
  writeFileSync(join(root, 'public', 'previews', 'tv-0123456789.PNG'), 'x');
  assert.match(checkLinkPreviews(root).join('\n'), /tv-0123456789\.PNG/);
});

test('no picture matches the list of the first download', () => {
  // O build-sw.mjs guarda `**/*.png`, com diferença entre maiúsculas e minúsculas no Linux, onde a imagem é feita.
  const script = readFileSync(join(webRoot, 'scripts', 'build-sw.mjs'), 'utf8');
  const extensions = /globPatterns: \['\*\*\/\*\.\{([^}]+)\}'\]/.exec(script)?.[1].split(',');
  assert.ok(extensions?.includes('png'));
  for (const file of pictures(webRoot)) {
    assert.ok(!extensions.includes(file.split('.').at(-1)), file);
  }
});
