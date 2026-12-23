import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fetchInstaller } from './fetch-installer.mjs';
import { writeVersionFiles } from './fetch-installer-release.mjs';

const SOURCE = 'https://github.com/n33miaz/uniover/releases/download/v0.89.0/uniover.exe';
const BYTES = Buffer.from('MZ fake installer');
const SHA = createHash('sha256').update(BYTES).digest('hex');

async function offer(windows) {
  const dir = await mkdtemp(join(tmpdir(), 'fetch-installer-'));
  const path = join(dir, 'instalador.json');
  await writeFile(path, JSON.stringify({ windows }));
  return { dir, path };
}
const get = async () => new Response(BYTES);
const base = { file: 'uniover.exe', url: '/conectar/uniover.exe', sha256: SHA, source: SOURCE };

test('writes the release file under the served name when the hash matches', async () => {
  const { dir, path } = await offer(base);
  const { target, size } = await fetchInstaller(path, join(dir, 'out'), get);
  assert.equal(size, BYTES.length);
  assert.deepEqual(await readFile(target), BYTES);
});

test('stops on a hash mismatch', async () => {
  const { dir, path } = await offer({ ...base, sha256: '0'.repeat(64) });
  await assert.rejects(fetchInstaller(path, join(dir, 'out'), get), /sha256 mismatch/);
});

test('refuses the moving latest release and urls outside the site', async () => {
  const latest = await offer({
    ...base,
    source: SOURCE.replace('download/v0.89.0', 'latest/download'),
  });
  await assert.rejects(
    fetchInstaller(latest.path, join(latest.dir, 'out'), get),
    /versioned release/,
  );
  const away = await offer({ ...base, url: SOURCE });
  await assert.rejects(fetchInstaller(away.path, join(away.dir, 'out'), get), /served by the site/);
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
