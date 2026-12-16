import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fetchInstaller } from './fetch-installer.mjs';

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
