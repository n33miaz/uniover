// Puts the guided installer on the site itself: reads `public/conectar/instalador.json`, downloads `windows.source` (one
// versioned release asset, never `latest`), checks it against `windows.sha256` and writes it to the given folder under the
// served name (`windows.file`). Any mismatch stops the image build. Usage: node fetch-installer.mjs <instalador.json> <dir>
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const RELEASE =
  /^https:\/\/github\.com\/n33miaz\/uniover\/releases\/download\/v\d+\.\d+\.\d+\/[\w.-]+$/;

export async function fetchInstaller(offerPath, outDir, get = fetch) {
  const { windows } = JSON.parse(await readFile(offerPath, 'utf8'));
  if (!windows || windows.url !== `/conectar/${windows.file}`) {
    throw new Error(
      'instalador.json: the url must be the file served by the site under /conectar/',
    );
  }
  if (!RELEASE.test(windows.source ?? ''))
    throw new Error('instalador.json: source must be a versioned release asset');
  if (!/^[0-9a-f]{64}$/.test(windows.sha256 ?? ''))
    throw new Error('instalador.json: sha256 must have 64 hex digits');
  const response = await get(windows.source, { redirect: 'follow' });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== windows.sha256)
    throw new Error(`sha256 mismatch: got ${hash}, expected ${windows.sha256}`);
  await mkdir(outDir, { recursive: true });
  const target = join(outDir, windows.file);
  await writeFile(target, bytes);
  return { target, size: bytes.length, hash };
}

if (process.argv[1]?.endsWith('fetch-installer.mjs')) {
  const [offerPath, outDir] = process.argv.slice(2);
  const { target, size, hash } = await fetchInstaller(offerPath, outDir);
  console.log(`${target}: ${size} bytes, sha256 ${hash}`);
}
