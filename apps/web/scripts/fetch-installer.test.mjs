import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fetchInstaller } from './fetch-installer.mjs';
import { writeVersionFiles } from './fetch-installer-release.mjs';

const RELEASES = 'https://github.com/n33miaz/uniover/releases/download';
const BYTES = Buffer.from('fake file');
const SHA = createHash('sha256').update(BYTES).digest('hex');
const SOURCE = `${RELEASES}/v0.89.0/uniover.exe`;
const base = { file: 'uniover.exe', url: '/conectar/uniover.exe', sha256: SHA, source: SOURCE };
const APP_SOURCE = `${RELEASES}/app-android-0123abcde/uniover-app.apk`;
const app = {
  file: 'uniover.apk',
  url: '/instalar/uniover.apk',
  sha256: SHA,
  build: 17806106,
  source: APP_SOURCE,
};

async function offer(content) {
  const dir = await mkdtemp(join(tmpdir(), 'fetch-installer-'));
  const path = join(dir, 'offer.json');
  await writeFile(path, JSON.stringify(content));
  return { path, out: join(dir, 'out') };
}
const get = async () => new Response(BYTES);
/** A refused offer is refused before anything is downloaded. */
const never = async () => assert.fail('nothing should be downloaded');

for (const [key, good] of Object.entries({ windows: base, android: app })) {
  test(`${key}: writes the release file where the site serves it when the hash matches`, async () => {
    const { path, out } = await offer({ [key]: good });
    const { target, size } = await fetchInstaller(path, out, get);
    assert.equal(target, join(out, ...good.url.split('/')));
    assert.equal(size, BYTES.length);
    assert.deepEqual(await readFile(target), BYTES);
  });

  test(`${key}: stops on a hash mismatch and writes nothing`, async () => {
    const { path, out } = await offer({ [key]: { ...good, sha256: '0'.repeat(64) } });
    await assert.rejects(fetchInstaller(path, out, get), /sha256 mismatch/);
    await assert.rejects(readFile(join(out, ...good.url.split('/'))), /ENOENT/);
  });

  test(`${key}: stops when the release does not answer with the file`, async () => {
    const { path, out } = await offer({ [key]: good });
    const missing = async () => new Response(null, { status: 404 });
    await assert.rejects(fetchInstaller(path, out, missing), /HTTP 404/);
  });

  test(`${key}: refuses a url outside its own folder`, async () => {
    for (const url of [good.source, `/${good.file}`, `/outra/${good.file}`]) {
      const { path, out } = await offer({ [key]: { ...good, url } });
      await assert.rejects(fetchInstaller(path, out, never), /served by the site/);
    }
  });
}

test('refuses moving tags, other hosts and the source of the other offer', async () => {
  const refused = {
    windows: [
      `${RELEASES.replace('download', 'latest/download')}/uniover.exe`,
      SOURCE.replace('github.com', 'example.test'),
      SOURCE.replace('n33miaz', 'other'),
      SOURCE.replace('uniover.exe', 'other.exe'),
      APP_SOURCE,
      undefined,
    ],
    android: [
      APP_SOURCE.replace('0123abcde', 'preview'),
      APP_SOURCE.replace('0123abcde', '0123abcd'),
      APP_SOURCE.replace('github.com', 'example.test'),
      `${APP_SOURCE}?other`,
      SOURCE,
      undefined,
    ],
  };
  for (const [key, sources] of Object.entries(refused)) {
    for (const source of sources) {
      const { path, out } = await offer({
        [key]: { ...{ windows: base, android: app }[key], source },
      });
      await assert.rejects(fetchInstaller(path, out, never), /fixed release/, `${key}: ${source}`);
    }
  }
});

test('refuses a file that describes no known offer', async () => {
  for (const content of [{}, { mac: app }, { windows: base, android: app }]) {
    const { path, out } = await offer(content);
    await assert.rejects(fetchInstaller(path, out, never), /one offer/);
  }
});

test('the files published by the site describe offers it accepts', async () => {
  for (const file of ['conectar/instalador.json', 'instalar/app.json']) {
    const path = fileURLToPath(new URL(`../public/${file}`, import.meta.url));
    const { out } = await offer({});
    // The fake bytes never have the published hash: reaching that check means the description was accepted.
    await assert.rejects(fetchInstaller(path, out, get), /sha256 mismatch/, file);
  }
});

test('the site tells the build of the app it offers', async () => {
  const path = fileURLToPath(new URL('../public/instalar/app.json', import.meta.url));
  const { build } = JSON.parse(await readFile(path, 'utf8')).android;
  assert.ok(Number.isInteger(build) && build > 0 && build <= 2_100_000_000, `build: ${build}`);
});

const SHELL = {
  android: { latest: '0.88.0', minimum: '0.80.0', url: 'https://example.test/uniover-app.apk' },
};
async function publicFolder() {
  const dir = await mkdtemp(join(tmpdir(), 'version-files-'));
  await mkdir(join(dir, 'conectar'));
  const old = { ...base, checksumUrl: `${SOURCE}.sha256` };
  await writeFile(join(dir, 'conectar', 'instalador.json'), JSON.stringify({ windows: old }));
  await writeFile(join(dir, 'app-shell.json'), JSON.stringify(SHELL));
  return dir;
}
const json = async (...path) => JSON.parse(await readFile(join(...path), 'utf8'));

test('a release points both version files at itself and keeps the rest', async () => {
  const dir = await publicFolder();
  const hash = 'b'.repeat(64);
  const changed = await writeVersionFiles(dir, '0.90.0', `${hash}  uniover.exe\n`);
  assert.deepEqual(changed, ['conectar/instalador.json', 'app-shell.json']);
  const source = SOURCE.replace('v0.89.0', 'v0.90.0');
  assert.deepEqual(await json(dir, 'conectar', 'instalador.json'), {
    windows: { ...base, sha256: hash, source, checksumUrl: `${source}.sha256` },
  });
  assert.deepEqual(await json(dir, 'app-shell.json'), {
    android: { ...SHELL.android, latest: '0.90.0' },
  });
  assert.deepEqual(await writeVersionFiles(dir, '0.90.0', `${hash}  uniover.exe\n`), []);
});

test('the installer described by the release is one the site accepts to serve', async () => {
  const dir = await publicFolder();
  await writeVersionFiles(dir, '0.90.0', `${SHA}  uniover.exe\n`);
  const { hash } = await fetchInstaller(
    join(dir, 'conectar', 'instalador.json'),
    join(dir, 'out'),
    get,
  );
  assert.equal(hash, SHA);
});

test('a bad version or checksum changes no file', async () => {
  const dir = await publicFolder();
  const good = `${SHA}  uniover.exe`;
  for (const [version, checksum] of [
    ['0.90', good],
    ['0.90.0-dev.1', good],
    ['0.90.0', ''],
    ['0.90.0', `${SHA}  other.exe`],
  ]) {
    await assert.rejects(writeVersionFiles(dir, version, checksum), /version|checksum/);
  }
  assert.deepEqual(await json(dir, 'app-shell.json'), SHELL);
});
