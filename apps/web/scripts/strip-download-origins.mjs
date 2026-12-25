// Takes the address the downloads are copied from out of the files the site serves: a person who uses the product only meets
// the address of the site. The web stage of the Dockerfile runs it before the build, because the pages import these files
// too: after the build the address would already be inside a script, whose name and precache entry come from its content.
// The files of the repository keep the fields: fetch-installer.mjs and fetch-installer-release.mjs use them.
// It rewrites the files in place. Usage: node strip-download-origins.mjs [public dir]
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const OFFER_FILES = ['conectar/instalador.json', 'instalar/app.json'];
const ORIGIN_FIELDS = ['source', 'checksumUrl'];

export async function stripDownloadOrigins(publicDir) {
  for (const file of OFFER_FILES) {
    const path = join(publicDir, file);
    const offers = JSON.parse(await readFile(path, 'utf8'));
    for (const offer of Object.values(offers)) {
      for (const field of ORIGIN_FIELDS) delete offer[field];
    }
    await writeFile(path, `${JSON.stringify(offers, null, 2)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const publicDir = process.argv[2] ?? fileURLToPath(new URL('../public', import.meta.url));
  await stripDownloadOrigins(publicDir);
  console.log(`[downloads] no origin in ${OFFER_FILES.join(', ')}`);
}
