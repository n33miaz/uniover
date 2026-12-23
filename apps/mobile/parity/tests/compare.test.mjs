import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareRecords, formatReport } from '../lib/compare.mjs';

const record = () => ({
  route: '/entrar',
  path: '/entrar',
  title: 'Entrar',
  themeColor: '#f2f5f1',
  commit: 'a15c88bf19e6c68ca749ec797844bdc3c78a4f82',
  assets: ['/chunk-A.js', '/main-B.js', '/styles-C.css'],
  dom: ['0 main .page', '1 h1 "Entrar"', '1 button .primary "Continuar"'],
  landmarks: [
    { key: 'main#0', x: 0, y: 24, width: 411, height: 800 },
    { key: 'h1#0', x: 16, y: 40, width: 200, height: 32 },
  ],
});

const fieldsOf = (differences) => differences.map((difference) => difference.field);

test('identical records have no difference', () => {
  assert.deepEqual(compareRecords(record(), record()), []);
});

test('one different asset address fails', () => {
  const app = record();
  app.assets[1] = '/main-OLD.js';
  const differences = compareRecords(record(), app);
  assert.deepEqual(fieldsOf(differences), ['assets']);
  assert.match(formatReport([{ route: '/entrar', differences }]), /\+ \/main-OLD\.js/);
});

test('one different text in the page fails', () => {
  const app = record();
  app.dom[1] = '1 h1 "Login"';
  const differences = compareRecords(record(), app);
  assert.deepEqual(fieldsOf(differences), ['dom']);
  const report = formatReport([{ route: '/entrar', differences }]);
  assert.match(report, /- 1 h1 "Entrar"/);
  assert.match(report, /\+ 1 h1 "Login"/);
});

test('a box moved by 5 px fails', () => {
  const app = record();
  app.landmarks[1].y += 5;
  const differences = compareRecords(record(), app);
  assert.deepEqual(fieldsOf(differences), ['landmarks']);
  assert.match(differences[0].lines.join('\n'), /h1#0.* y 40 -> 45/);
});

test('the box tolerance is a parameter and defaults to 2 px', () => {
  const app = record();
  app.landmarks[1].y += 2;
  assert.deepEqual(compareRecords(record(), app), []);
  assert.deepEqual(fieldsOf(compareRecords(record(), app, { boxTolerance: 1 })), ['landmarks']);
});

test('a landmark present on one side only fails', () => {
  const app = record();
  app.landmarks.pop();
  assert.deepEqual(fieldsOf(compareRecords(record(), app)), ['landmarks']);
});

for (const field of ['path', 'title', 'themeColor', 'commit']) {
  test(`a different ${field} fails`, () => {
    const app = record();
    app[field] = 'other';
    assert.deepEqual(fieldsOf(compareRecords(record(), app)), [field]);
  });
}

test('an empty page is never accepted as equal', () => {
  const empty = { ...record(), dom: [] };
  assert.deepEqual(fieldsOf(compareRecords(empty, empty)), ['dom']);
});
