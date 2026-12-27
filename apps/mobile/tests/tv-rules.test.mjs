import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const tv = 'android/app/src/main/java/br/uniover/app/tv';
const rules = `${tv}/core/TvRules.java`;
const agentKeys = '../agent/src/uniover_agent/adapters/tv_remote_keys.py';
const agentLinks = '../agent/src/uniover_agent/core/tv/handler_types.py';

const between = (path, start, end) => {
  const text = read(path);
  const from = text.indexOf(start);
  assert.ok(from >= 0, `no ${JSON.stringify(start)} in ${path}`);
  const to = text.indexOf(end, from);
  assert.ok(to >= 0, `no ${JSON.stringify(end)} after ${JSON.stringify(start)} in ${path}`);
  return text.slice(from, to);
};
const quoted = (text) => [...text.matchAll(/"([^"{}]+)"/g)].map((match) => match[1]);

test('the app presses the keys of the agent, except the power one', () => {
  const python = between(agentKeys, '\nKEY_CODES: Final[Mapping', '\n}\n');
  const names = quoted(python.replace(/: "KEYCODE_[^"]*"/g, '')).filter((name) => /^[A-Z_]+$/.test(name) && name !== 'POWER');
  const java = quoted(between(rules, 'private static Set<String> keys()', 'return '));
  assert.ok(names.length > 10);
  assert.deepEqual(java.filter((name) => name !== 'NUM_').sort(), names.sort());
  assert.ok(java.includes('NUM_'));
});

test('the app opens the link schemes of the agent', () => {
  const python = quoted(between(agentLinks, 'DEFAULT_LINK_SCHEMES: Final', '\n'));
  const java = quoted(between(rules, 'LINK_SCHEMES =', ';'));
  assert.deepEqual(java.sort(), python.sort());
});

test('the Android workflow runs when the agent changes a file compared here', () => {
  const workflow = '../../.github/workflows/app-android.yml';
  for (const event of ['push', 'pull_request']) {
    const paths = between(workflow, `\n  ${event}:\n`, "'.github/scripts/app-android/**'");
    for (const path of [agentKeys, agentLinks]) {
      assert.ok(paths.includes(`- '${posix.join('apps/mobile', path)}'`), `${path} is not in the ${event} paths of ${workflow}`);
    }
  }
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
