import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { creditedWorks, filesNamingHost } from './check-download-origins.mjs';
import { OFFER_FILES, stripDownloadOrigins } from './strip-download-origins.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const folder = () => mkdtemp(join(tmpdir(), 'download-origins-'));

test('takes only the origin of the download out of the files the site serves', async () => {
  const dir = await folder();
  await cp(fileURLToPath(new URL('../public', import.meta.url)), dir, {
    recursive: true,
    filter: (path) => !/\.(png|webp|woff2?)$/.test(path),
  });
  await stripDownloadOrigins(dir);
  for (const file of OFFER_FILES) {
    const [[key, offer]] = Object.entries(JSON.parse(read(`../public/${file}`)));
    const { source, checksumUrl: _, ...kept } = offer;
    assert.ok(source, `${file} of the repository keeps its source`);
    assert.deepEqual(JSON.parse(await readFile(join(dir, file), 'utf8')), { [key]: kept });
  }
  assert.deepEqual(await filesNamingHost(dir, []), []);
});

test('finds the release host in any file, but not in a credit or in the connector script', async () => {
  const dir = await folder();
  const credits = ['github.com/someone/art'];
  await mkdir(join(dir, 'conectar'));
  await writeFile(join(dir, 'conectar', 'conectar-uniover.cmd'), 'https://github.com/x/y');
  await writeFile(join(dir, 'credits.js'), 'a="https://github.com/someone/art/blob/1";');
  assert.deepEqual(await filesNamingHost(dir, credits), []);
  await writeFile(join(dir, 'both.js'), '"github.com/someone/art","https://github.com/x/y"');
  await writeFile(join(dir, 'other.js'), 'a="https://github.com/someone/artful";');
  await writeFile(join(dir, 'conectar', 'raw.json'), '"https://raw.GitHubUserContent.com/x"');
  assert.deepEqual(await filesNamingHost(dir, credits), [
    'both.js',
    'conectar/raw.json',
    'other.js',
  ]);
});

test('refuses to approve an empty build', async () => {
  await assert.rejects(filesNamingHost(await folder(), []), /no files/);
});

test('the credits are only of works of other people', async () => {
  const works = await creditedWorks();
  assert.ok(works.length > 0);
  assert.deepEqual(
    works.filter((work) => work.includes('uniover')),
    [],
  );
});

test('the image builds the site without the origins and downloads with the original files', () => {
  const dockerfile = read('../../../Dockerfile');
  const copy = dockerfile.search(/^COPY apps\/web\/ \.\/$/m);
  const strip = dockerfile.search(/^RUN .*node scripts\/strip-download-origins\.mjs/m);
  const build = dockerfile.search(/^RUN npm run build$/m);
  assert.ok(copy >= 0 && copy < strip && strip < build);
  assert.match(
    dockerfile,
    /^COPY apps\/web\/scripts\/fetch-installer\.mjs .*instalador\.json .*app\.json/m,
  );
});
