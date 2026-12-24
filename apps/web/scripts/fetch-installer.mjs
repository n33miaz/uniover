// Puts the downloads on the site itself: the guided installer of the PC (`public/conectar/instalador.json`) and the Android
// app (`public/instalar/app.json`). Each file describes one offer. Its `source`, one asset of a fixed release and never a
// moving tag, is checked against `sha256` and written under the folder and the name the site serves (`url`). Any mismatch
// stops the image build. Usage: node fetch-installer.mjs <dir> <offer.json>...
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const RELEASES = String.raw`^https://github\.com/n33miaz/uniover/releases/download`;
const OFFERS = {
  windows: {
    url: '/conectar/uniover.exe',
    source: new RegExp(String.raw`${RELEASES}/v\d+\.\d+\.\d+/uniover\.exe$`),
  },
  android: {
    url: '/instalar/uniover.apk',
    source: new RegExp(String.raw`${RELEASES}/app-android-[0-9a-f]{9}/uniover-app\.apk$`),
  },
};

export async function fetchInstaller(offerPath, outDir, get = fetch) {
  const name = basename(offerPath);
  const entries = Object.entries(JSON.parse(await readFile(offerPath, 'utf8')));
  const [key, offer] = entries[0] ?? [];
  if (entries.length !== 1 || !Object.hasOwn(OFFERS, key))
    throw new Error(`${name}: must describe one offer: ${Object.keys(OFFERS).join(' or ')}`);
  const { url, source } = OFFERS[key];
  if (offer.url !== url || offer.file !== basename(url))
    throw new Error(`${name}: file and url must be the ones served by the site, ${url}`);
  if (!source.test(offer.source ?? ''))
    throw new Error(`${name}: source must be the ${key} asset of a fixed release`);
  if (!/^[0-9a-f]{64}$/.test(offer.sha256 ?? ''))
    throw new Error(`${name}: sha256 must have 64 hex digits`);
  const response = await get(offer.source, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${name}: download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== offer.sha256)
    throw new Error(`${name}: sha256 mismatch: got ${hash}, expected ${offer.sha256}`);
  const target = join(outDir, url);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return { target, size: bytes.length, hash };
}

if (process.argv[1]?.endsWith('fetch-installer.mjs')) {
  const [outDir, ...offerPaths] = process.argv.slice(2);
  if (offerPaths.length === 0) throw new Error('usage: fetch-installer.mjs <dir> <offer.json>...');
  for (const offerPath of offerPaths) {
    const { target, size, hash } = await fetchInstaller(offerPath, outDir);
    console.log(`${target}: ${size} bytes, sha256 ${hash}`);
  }
}
