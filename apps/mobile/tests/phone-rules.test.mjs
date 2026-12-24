import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const main = 'android/app/src/main';
const phone = `${main}/java/br/uniover/app/phone`;

const numberOf = (text, name) => {
  const match = text.match(new RegExp(`\\b${name} = ([\\d_ *]+);`));
  assert.ok(match, `no ${name}`);
  return match[1].split('*').reduce((total, part) => total * Number(part.replaceAll('_', '')), 1);
};
const quoted = (text, start) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `no ${start}`);
  return [...text.slice(from, text.indexOf(';', from)).matchAll(/["']([a-z]+\/[a-z]+)["']/g)].map((match) => match[1]);
};

test('the app and the site share by the same limits', () => {
  const java = read(`${phone}/ShareRequest.java`);
  const web = read('../web/src/app/core/native/phone-functions.ts');
  for (const name of ['MAX_TITLE', 'MAX_TEXT', 'MAX_URL', 'MAX_FILES', 'MAX_BYTES']) {
    assert.equal(numberOf(web, name), numberOf(java, name), name);
  }
  const types = quoted(java, 'Set<String> TYPES');
  assert.ok(types.length > 3);
  assert.deepEqual(quoted(web, 'const TYPES').sort(), types.sort());
});

test('the phone functions log nothing', () => {
  const files = readdirSync(join(root, phone));
  assert.ok(files.length > 3);
  for (const name of files) {
    assert.doesNotMatch(read(`${phone}/${name}`), /\bLog\.|Logger|System\.(out|err)|printStackTrace/, name);
  }
});

test('the app finds the camera app and does not ask for the camera itself', () => {
  const manifest = read(`${main}/AndroidManifest.xml`);
  const queries = manifest.match(/<queries>[\s\S]*?<\/queries>/);
  assert.ok(queries, 'no queries');
  assert.deepEqual(
    [...queries[0].matchAll(/android:name="([^"]+)"/g)].map((match) => match[1]),
    ['android.media.action.IMAGE_CAPTURE'],
  );
  assert.doesNotMatch(manifest, /permission\.CAMERA/);
  // Where Capacitor puts the photo the camera app writes, and where the copies of a share are.
  const paths = read(`${main}/res/xml/file_paths.xml`);
  assert.match(paths, /<external-path /);
  assert.match(paths, /<cache-path /);
});
