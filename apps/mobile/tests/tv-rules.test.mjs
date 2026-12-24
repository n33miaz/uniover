import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const tv = 'android/app/src/main/java/br/uniover/app/tv';
const agent = '../agent/src/uniover_agent';

const between = (text, start, end) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `no ${start}`);
  return text.slice(from, text.indexOf(end, from));
};
const quoted = (text) => [...text.matchAll(/"([^"{}]+)"/g)].map((match) => match[1]);

test('the app presses the keys of the agent, except the power one', () => {
  const python = between(read(`${agent}/adapters/tv_remote_v2.py`), 'KEY_CODES: Final[Mapping', '\n}\n');
  const names = quoted(python.replace(/: "KEYCODE_[^"]*"/g, '')).filter((name) => /^[A-Z_]+$/.test(name) && name !== 'POWER');
  const java = quoted(between(read(`${tv}/core/TvRules.java`), 'private static Set<String> keys()', 'return '));
  assert.ok(names.length > 10);
  assert.deepEqual(java.filter((name) => name !== 'NUM_').sort(), names.sort());
  assert.ok(java.includes('NUM_'));
});

test('the app opens the link schemes of the agent', () => {
  const python = quoted(between(read(`${agent}/core/tv/handlers.py`), 'DEFAULT_LINK_SCHEMES', '\n'));
  const java = quoted(between(read(`${tv}/core/TvRules.java`), 'LINK_SCHEMES =', ';'));
  assert.deepEqual(java.sort(), python.sort());
});

test('the native TV control logs nothing', () => {
  const files = readdirSync(join(root, tv), { recursive: true })
    .map((name) => join(tv, name))
    .filter((path) => statSync(join(root, path)).isFile());
  assert.ok(files.length > 20);
  for (const path of files) {
    assert.doesNotMatch(read(path), /\bLog\.|Logger|System\.(out|err)|printStackTrace/, path);
  }
});
