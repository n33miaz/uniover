// What an update downloads, on two real builds that differ in one word: `npm run test:stable-imports` (about a minute). The
// rules of the rewrite are in stable-imports.test.mjs, which runs with the lint.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { stabilizeFolder } from './stable-imports.mjs';

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const SOURCES = ['src', 'public', 'assets-derived', 'angular.json', 'package.json'];
const CHANGED = 'src/app/modules/shopping/shopping.routes.ts';
const run = promisify(execFile);

// Inside the project, so the copies find its node_modules; `dist` is not versioned.
await mkdir(join(webRoot, 'dist'), { recursive: true });
const work = await mkdtemp(join(webRoot, 'dist', 'stable-imports-'));
after(() => rm(work, { recursive: true, force: true }));

async function buildCopy(name, change) {
  const root = join(work, name);
  await mkdir(root);
  for (const source of [...SOURCES, 'tsconfig.json', 'tsconfig.app.json'])
    await cp(join(webRoot, source), join(root, source), { recursive: true });
  const file = join(root, CHANGED);
  const before = await readFile(file, 'utf8');
  const text = change(before);
  await writeFile(file, text);
  const cli = join(webRoot, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
  await run(process.execPath, [cli, 'build', '--stats-json'], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { dist: join(root, 'dist', 'web'), changed: text !== before };
}

async function newFiles(before, after) {
  const code = async (dist) =>
    (await readdir(join(dist, 'browser'))).filter((name) => /-[\w-]{8}\.(js|css)$/.test(name));
  const known = new Set(await code(before));
  const names = (await code(after)).filter((name) => !known.has(name));
  const page = gzipSync(await readFile(join(after, 'browser', 'index.html'))).length;
  let bytes = 0;
  for (const name of names) bytes += gzipSync(await readFile(join(after, 'browser', name))).length;
  return { names, bytes, page };
}

test('one changed word in the routes of Compras gives at most 3 files a new name', async (t) => {
  const [before, after] = await Promise.all([
    buildCopy('before', (text) => text),
    buildCopy('after', (text) => text.replace(':Lista`', ':Listas`')),
  ]);
  assert.ok(after.changed, 'the word to change is in the routes');
  const hashed = await newFiles(before.dist, after.dist);
  for (const { dist } of [before, after])
    await stabilizeFolder(join(dist, 'browser'), join(dist, 'browser-stats.json'));
  const stable = await newFiles(before.dist, after.dist);
  for (const [name, { names, bytes, page }] of Object.entries({ hashed, stable }))
    t.diagnostic(`${name}: ${names.length} new names, ${bytes} B gzip, page ${page} B gzip`);
  assert.ok(stable.names.length <= 3, `${stable.names.length} new names`);
});
