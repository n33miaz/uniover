import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const app = 'android/app/src/main/java/br/uniover/app';
const plugin = read(`${app}/FilesPlugin.java`);
const saves = read(`${app}/files/PieceSaves.java`);
const web = read('../web/src/app/core/download/browser-file-download.ts');

const product = (text) => text.split('*').reduce((total, part) => total * Number(part.replaceAll('_', '')), 1);
const inJava = (name) => {
  const match = saves.match(new RegExp(`\\b${name} = ([\\d_ *]+);`));
  assert.ok(match, `no ${name}`);
  return product(match[1]);
};
/** The default of an injection token. */
const inWeb = (name) => {
  const match = web.match(new RegExp(`const ${name} = [\\s\\S]*?factory: \\(\\) => ([\\d_ *]+)`));
  assert.ok(match, `no ${name}`);
  return product(match[1]);
};
const types = (text, start) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `no ${start}`);
  return [...text.slice(from, text.indexOf(';', from)).matchAll(/["']([a-z]+\/[a-z]+)["']/g)].map((match) => match[1]);
};

test('the app and the site save in pieces by the same limits', () => {
  assert.equal(inWeb('NATIVE_SAVE_PIECE_BYTES'), inJava('MAX_PIECE_BYTES'));
  assert.equal(inWeb('NATIVE_SAVE_PIECES_MAX_BYTES'), inJava('MAX_FILE_BYTES'));
});

test('the site knows the types that an older app saves', () => {
  const allowed = types(plugin, 'Set<String> ALLOWED_TYPES');
  assert.ok(allowed.length > 3);
  assert.deepEqual(types(web, 'const NATIVE_SAVE_TYPES').sort(), allowed.sort());
});

test('the app has the methods that the site calls', () => {
  const site = read('../web/src/app/core/native/native-plugins.ts').match(/interface UniOverFilesPlugin \{[\s\S]*?\n\}/)[0];
  const called = [...site.matchAll(/^ {2}(\w+)\??\(/gm)].map((match) => match[1]);
  assert.deepEqual(called, ['save', 'begin', 'append', 'finish', 'cancel']);
  for (const name of called) {
    assert.match(plugin, new RegExp(`@PluginMethod\\s+public void ${name}\\(PluginCall call\\)`), name);
  }
});

test('saving a file logs nothing', () => {
  const files = readdirSync(join(root, app, 'files')).map((name) => `files/${name}`);
  assert.ok(files.length > 3);
  for (const name of ['FilesPlugin.java', 'FileRules.java', ...files]) {
    assert.doesNotMatch(read(`${app}/${name}`), /\bLog\.|Logger|System\.(out|err)|printStackTrace/, name);
  }
});

test('the README has the limits', () => {
  const readme = read('README.md');
  for (const name of ['MAX_PIECE_BYTES', 'MAX_FILE_BYTES', 'IDLE_MS']) {
    assert.match(readme, new RegExp(`^\\|.*\`PieceSaves\\.${name}\``, 'm'), name);
  }
});
