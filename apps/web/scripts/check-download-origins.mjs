// Fails when a file of the built site names the host of the releases. Only two things may: the credits of works of other
// people, and the connector script, which Windows runs. Run it after strip-download-origins.mjs and the build.
// Usage: node check-download-origins.mjs [built site]
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOST = /github/i;
const REPOSITORY = /github\.com\/[\w.-]+\/[\w.-]+/g;
const CONNECTOR = 'conectar/conectar-uniover.cmd';
const CREDITS = [
  'credits/credits.data.ts',
  'illustrations/illustration-map.ts',
  'illustrations/open-art-illustrations.ts',
];

/** The repositories the credits link to: the build mixes their files into scripts with other names. */
export async function creditedWorks() {
  const training = new URL('../src/app/modules/training/', import.meta.url);
  const texts = await Promise.all(CREDITS.map((file) => readFile(new URL(file, training), 'utf8')));
  return [...new Set(texts.join('\n').match(REPOSITORY))];
}

export async function filesNamingHost(siteDir, credits) {
  const entries = await readdir(siteDir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  if (files.length === 0) throw new Error(`no files in ${siteDir}`);
  const found = [];
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name);
    const served = path.slice(join(siteDir, '/').length).replaceAll('\\', '/');
    if (served === CONNECTOR) continue;
    const text = (await readFile(path, 'latin1')).replace(REPOSITORY, (address) =>
      credits.includes(address) ? '' : address,
    );
    if (HOST.test(text)) found.push(served);
  }
  return found.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const siteDir = process.argv[2] ?? fileURLToPath(new URL('../dist/web/browser', import.meta.url));
  const found = await filesNamingHost(siteDir, await creditedWorks());
  for (const file of found) console.error(`${file}: names the host of the releases`);
  if (found.length > 0) process.exit(1);
  console.log('[downloads] the built site does not name the host of the releases');
}
