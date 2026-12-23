// Points the version files the site serves at one release: `conectar/instalador.json` (the installer and its SHA-256) and
// `app-shell.json` (the phone shell version). Everything else in them stays as it is.
// Usage: node fetch-installer-release.mjs <public dir> <x.y.z> <uniover.exe.sha256>
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writeVersionFiles(publicDir, version, checksum) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version must be x.y.z, got '${version}'`);
  const sha256 = /^([0-9a-f]{64}) [ *]uniover\.exe\s*$/.exec(checksum)?.[1];
  if (!sha256) throw new Error('the checksum file does not describe uniover.exe');
  const source = `https://github.com/n33miaz/uniover/releases/download/v${version}/uniover.exe`;
  const updates = {
    'conectar/instalador.json': ['windows', { sha256, source, checksumUrl: `${source}.sha256` }],
    'app-shell.json': ['android', { latest: version }],
  };
  const changed = [];
  for (const [file, [key, fields]] of Object.entries(updates)) {
    const path = join(publicDir, file);
    const before = JSON.parse(await readFile(path, 'utf8'));
    const after = { ...before, [key]: { ...before[key], ...fields } };
    if (JSON.stringify(after) === JSON.stringify(before)) continue;
    await writeFile(path, `${JSON.stringify(after, null, 2)}\n`);
    changed.push(file);
  }
  return changed;
}

if (process.argv[1]?.endsWith('fetch-installer-release.mjs')) {
  const [publicDir, version, checksumPath] = process.argv.slice(2);
  const changed = await writeVersionFiles(publicDir, version, await readFile(checksumPath, 'utf8'));
  for (const file of changed) {
    console.log(
      `::warning::${file} on the site is not at ${version} yet: commit the one in the version-files artifact.`,
    );
  }
  if (changed.length === 0) console.log(`Both version files are at ${version}.`);
}
