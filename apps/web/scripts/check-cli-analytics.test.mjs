import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkCliAnalytics } from './check-cli-analytics.mjs';

test('aceita cli.analytics false', () => {
  assert.equal(checkCliAnalytics('{"cli":{"analytics":false}}'), null);
});

test('rejeita cli.analytics ausente, true ou texto', () => {
  assert.match(checkCliAnalytics('{}'), /cli\.analytics/);
  assert.match(checkCliAnalytics('{"cli":{}}'), /cli\.analytics/);
  assert.match(checkCliAnalytics('{"cli":{"analytics":true}}'), /cli\.analytics/);
  assert.match(checkCliAnalytics('{"cli":{"analytics":"false"}}'), /cli\.analytics/);
});

test('rejeita JSON inválido', () => {
  assert.match(checkCliAnalytics('{'), /inválido/);
});

test('o angular.json do projeto desativa a telemetria', () => {
  const text = readFileSync(new URL('../angular.json', import.meta.url), 'utf8');
  assert.equal(checkCliAnalytics(text), null);
});
