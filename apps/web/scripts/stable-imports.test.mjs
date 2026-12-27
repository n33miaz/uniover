import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isEnabled, stabilize } from './stable-imports.mjs';

const page =
  '<html><head><script src="boot-skeleton.js" defer></script></head><body><app-root></app-root>' +
  '<script src="polyfills-AAAAAAAA.js" type="module"></script>' +
  '<script src="main-BBBBBBBB.js" type="module"></script></body></html>';

/** Main opens a route, which shares a chunk with it; the route also imports main, as the real build does. */
function build({
  route = 'export const word="one";',
  names = ['BBBBBBBB', 'route--1', 'shared_1'],
} = {}) {
  const [main, lazy, shared] = names;
  return {
    html: page.replace('BBBBBBBB', main),
    files: new Map([
      ['polyfills-AAAAAAAA.js', 'globalThis.p=1;'],
      [
        `main-${main}.js`,
        `import{a}from"./chunk-${shared}.js";export const m=()=>import(\`./chunk-${lazy}.js\`);`,
      ],
      [
        `chunk-${lazy}.js`,
        `import"./chunk-${shared}.js";import{m}from"./main-${main}.js";${route}`,
      ],
      [`chunk-${shared}.js`, 'export const a=1;'],
    ]),
    stats: {
      outputs: {
        'polyfills-AAAAAAAA.js': { entryPoint: 'angular:polyfills', inputs: {} },
        [`main-${main}.js`]: { entryPoint: 'src/main.ts', inputs: { 'src/main.ts': {} } },
        [`chunk-${lazy}.js`]: { entryPoint: 'src/route.ts', inputs: { 'src/route.ts': {} } },
        [`chunk-${shared}.js`]: { inputs: { 'src/b.ts': {}, 'src/a.ts': {} } },
      },
    },
  };
}
const moduleScripts = (html) =>
  [...html.matchAll(/<script src="([^"]+)" type="module"/g)].map(([, src]) => src);
const mapOf = (html) =>
  JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]).imports;

test('every import goes through the map of the page, which names files that exist', () => {
  const { html, files } = stabilize(build());
  const map = mapOf(html);
  const used = new Set();
  for (const [name, text] of files) {
    assert.doesNotMatch(text, /(?:main|chunk)-[\w-]{8}\.js/, name);
    for (const [, specifier] of text.matchAll(/(?:from|import\(?)["'`]([^"'`]+)["'`]/g))
      used.add(specifier);
  }
  assert.deepEqual([...used].sort(), Object.keys(map).sort());
  assert.equal(used.size, 3);
  for (const target of Object.values(map)) assert.ok(files.has(target.slice(2)), target);
});

test('the map comes before the first module script and the scripts of the page exist', () => {
  const { html, files } = stabilize(build());
  assert.ok(html.indexOf('type="importmap"') < html.indexOf('type="module"'));
  const scripts = moduleScripts(html);
  assert.equal(scripts.length, 3);
  for (const src of scripts) assert.ok(files.has(src), src);
});

test('the new names keep the shape the long cache accepts', () => {
  for (const name of stabilize(build()).files.keys())
    assert.match(name, /^(?:(?:main|polyfills)-[A-Z0-9]{8}|chunk-[A-Za-z0-9_-]{8})\.js$/);
});

test('a change in one file renames that file and the mark of the version, whatever names the build gave', () => {
  const before = stabilize(build());
  const after = stabilize(
    build({ route: 'export const word="two";', names: ['CCCCCCCC', 'route--2', 'shared_2'] }),
  );
  const fresh = [...after.files.keys()].filter((name) => !before.files.has(name));
  const [mark] = moduleScripts(after.html).filter((name) => fresh.includes(name));
  assert.equal(fresh.length, 2);
  assert.match(after.files.get(fresh.find((name) => name !== mark)), /two/);
  // The open page tells an old version from a new one by its module scripts: one of them has to change every time.
  assert.ok(mark);
  assert.deepEqual(Object.keys(mapOf(after.html)), Object.keys(mapOf(before.html)));
});

test('a page that already has the map stays as it is', () => {
  const { html, files } = stabilize(build());
  const again = stabilize({ html, files, stats: { outputs: {} } });
  assert.equal(again.html, html);
  assert.equal(again.renames.size, 0);
});

test('stops on a reference it cannot rewrite, a file without sources and two files with one name', () => {
  const odd = build({ route: 'new Worker("chunk-shared_1.js");' });
  assert.throws(() => stabilize(odd), /still names/);
  const unknown = build();
  delete unknown.stats.outputs['chunk-shared_1.js'];
  assert.throws(() => stabilize(unknown), /not in the build stats/);
  const twin = build();
  twin.stats.outputs['chunk-shared_1.js'].entryPoint = 'src/route.ts';
  assert.throws(() => stabilize(twin), /same stable name/);
  const noModule = { ...build(), html: '<html></html>' };
  assert.throws(() => stabilize(noModule), /no module script/);
});

test('the build script says on or off and STABLE_IMPORTS wins for one build', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(
    scripts.build,
    /^ng build --stats-json && .*stable-imports\.mjs (?:on|off) && .*build-sw\.mjs$/,
  );
  assert.equal(isEnabled('off', {}), false);
  assert.equal(isEnabled('on', {}), true);
  assert.equal(isEnabled('off', { STABLE_IMPORTS: 'on' }), true);
  assert.equal(isEnabled('on', { STABLE_IMPORTS: 'off' }), false);
  assert.throws(() => isEnabled(undefined, {}), /on or off/);
});
