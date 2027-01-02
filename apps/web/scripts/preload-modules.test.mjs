import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPreloads } from './preload-modules.mjs';
import { stabilize } from './stable-imports.mjs';

const page =
  '<html><head><meta charset="utf-8"><base href="/"><style>a{}</style></head><body><app-root></app-root>' +
  '<script src="boot-skeleton.js" defer nonce="n"></script>' +
  '<script src="main-AAAAAAAA.js" type="module" nonce="n"></script></body></html>';
const now = (path) => ({ path, kind: 'import-statement' });
const later = (path) => ({ path, kind: 'dynamic-import' });
const stats = {
  outputs: {
    'main-AAAAAAAA.js': {
      entryPoint: 'src/main.ts',
      inputs: { 'src/main.ts': {} },
      imports: [now('chunk-SHAREDAA.js'), later('chunk-HOMEAAAA.js')],
    },
    'chunk-SHAREDAA.js': { inputs: { 'src/shared.ts': {} }, imports: [] },
    'chunk-HOMEAAAA.js': {
      entryPoint: 'src/home.ts',
      inputs: { 'src/home.ts': {} },
      imports: [now('chunk-SHAREDAA.js'), now('chunk-CARDSAAA.js'), later('chunk-SHEETAAA.js')],
    },
    'chunk-CARDSAAA.js': {
      inputs: { 'src/cards.ts': {} },
      imports: [now('chunk-DEEPAAAA.js'), now('outside')],
    },
    'chunk-DEEPAAAA.js': { inputs: { 'src/deep.ts': {} } },
    'chunk-SHEETAAA.js': { entryPoint: 'src/sheet.ts', inputs: { 'src/sheet.ts': {} } },
  },
};
const home = ['src/home.ts'];
const links = (html) =>
  [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map(([, href]) => href);
const homeFiles = (html) =>
  /<meta name="uniover:home-files" content="([^"]*)">/.exec(html)[1].split(' ');

test('the head asks for the scripts of the page and what they import', () => {
  const html = addPreloads(page, stats, home);
  assert.deepEqual(links(html), ['main-AAAAAAAA.js', 'chunk-SHAREDAA.js']);
  assert.ok(html.indexOf('<base') < html.indexOf('modulepreload'));
  assert.ok(html.indexOf('modulepreload') < html.indexOf('<style'));
});

test('the list of Início has every level of imports, without the entry and what loads later', () => {
  const html = addPreloads(page, stats, home);
  assert.deepEqual(homeFiles(html), [
    'chunk-HOMEAAAA.js',
    'chunk-CARDSAAA.js',
    'chunk-DEEPAAAA.js',
  ]);
});

test('a second run changes nothing', () => {
  const html = addPreloads(page, stats, home);
  assert.equal(addPreloads(html, stats, home), html);
});

test('a screen that left the build breaks the build instead of losing its list', () => {
  assert.throws(() => addPreloads(page, stats, ['src/gone.ts']), /src\/gone\.ts/);
  assert.throws(() => addPreloads('<base href="/">', stats, home), /no module script/);
});

test('the stable names reach both lists, and the import map comes first', () => {
  const files = new Map(
    Object.entries(stats.outputs).map(([name, { imports = [] }]) => [
      name,
      imports
        .filter(({ path }) => path.startsWith('chunk-'))
        .map(({ path, kind }) =>
          kind === 'dynamic-import' ? `import("./${path}");` : `import"./${path}";`,
        )
        .join('') + `/* ${name.slice(6, 9)} */`,
    ]),
  );
  const result = stabilize({ html: addPreloads(page, stats, home), files, stats });
  for (const name of [...links(result.html), ...homeFiles(result.html)])
    assert.ok(result.files.has(name), name);
  assert.ok(result.html.indexOf('importmap') < result.html.indexOf('modulepreload'));
});
