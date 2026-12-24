import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SCREENS } from '../lib/screens.mjs';
import { findSetup, parseSetups, readSetups } from '../lib/setups.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const setups = readSetups();
const file = (change) => {
  const content = JSON.parse(read('../setups.json'));
  change(content);
  return content;
};

test('the default setup is the list of public addresses', () => {
  const setup = findSetup(setups);
  assert.equal(setup.name, 'public');
  assert.equal(setup.signedIn, false);
  assert.deepEqual(
    setup.pages.map((page) => page.path),
    ['/', '/entrar', '/tv/', '/pc/', '/treino/', '/compras/', '/address-that-does-not-exist'],
  );
});

test('signed-in screens are compared in light, in dark and on a small screen', () => {
  const signedIn = setups.filter((setup) => setup.signedIn);
  assert.deepEqual(
    signedIn.map(({ scheme, size }) => `${scheme} ${size}`),
    ['light 1080x2400', 'dark 1080x2400', 'light 960x1920'],
  );
  const compared = new Set(signedIn.flatMap((setup) => setup.pages.map((page) => page.name)));
  assert.deepEqual([...compared].sort(), Object.keys(SCREENS).sort());
});

test('every page of a signed-in setup says what proves that it opened', () => {
  for (const [name, screen] of Object.entries(SCREENS)) {
    assert.match(screen.path, /^\//, name);
    assert.ok(screen.shows, name);
  }
});

test('an unknown setup, screen or size is refused by name', () => {
  assert.throws(() => findSetup(setups, 'other'), /other.*public, signed-in-light/);
  assert.throws(() => parseSetups(file((c) => c.signedInScreens.push('nothing'))), /nothing/);
  assert.throws(
    () => parseSetups(file((c) => (c.setups[1].size = 'big'))),
    /signed-in-light.*size/,
  );
  assert.throws(
    () => parseSetups(file((c) => (c.setups[1].scheme = 'x'))),
    /signed-in-light.*scheme/,
  );
  assert.throws(() => parseSetups(file((c) => (c.setups[3].except = ['x']))), /signed-in-small.*x/);
  assert.throws(() => parseSetups(file((c) => (c.setups[1].name = 'public'))), /public.*twice/);
});

test('the workflow runs every setup', () => {
  const workflow = read('../../../../.github/workflows/app-parity.yml');
  const [, list] = /^ +setup: \[(.+)\]$/m.exec(workflow) ?? [];
  assert.deepEqual(
    list?.split(', '),
    setups.map((setup) => setup.name),
  );
});
