import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCliAnalytics } from './check-cli-analytics.mjs';

test('accepts cli.analytics set to false', () => {
  assert.deepEqual(checkCliAnalytics({ cli: { analytics: false } }), []);
});

test('rejects a missing cli section', () => {
  assert.equal(checkCliAnalytics({}).length, 1);
});

test('rejects a missing cli.analytics', () => {
  assert.equal(checkCliAnalytics({ cli: { packageManager: 'npm' } }).length, 1);
});

test('rejects cli.analytics set to true, a string or null', () => {
  for (const analytics of [true, 'false', null, 0]) {
    assert.equal(checkCliAnalytics({ cli: { analytics } }).length, 1, String(analytics));
  }
});

test('angular.json disables the CLI analytics prompt', () => {
  const file = fileURLToPath(new URL('../angular.json', import.meta.url));
  assert.deepEqual(checkCliAnalytics(JSON.parse(readFileSync(file, 'utf8'))), []);
});
