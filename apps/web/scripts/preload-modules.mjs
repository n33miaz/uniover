// Asks for the scripts of the first screen together, instead of one after the other. Each file of the build names the next ones
// inside it, so the browser only finds a file after reading the one before: opening Início took a run of 16.
//
// Runs after `ng build --stats-json` and defer-styles.mjs, and before stable-imports.mjs, which renames files and also changes
// their names here. Two lists, both read from the build stats, never written by hand:
//   1. the scripts every address starts with go in the head, as `<link rel="modulepreload">`;
//   2. the ones of Início go in a <meta>: boot-skeleton.js asks for them only at `/` and on a device that knows an account, so a
//      visitor never downloads the app.
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const HOME_ENTRIES = [
  'src/app/core/layout/app-shell.ts',
  'src/app/modules/home/home.routes.ts',
  'src/app/modules/home/home-page.ts',
];
const HOME_MARK = 'uniover:home-files';
const MODULE_SCRIPT = /<script[^>]*\ssrc="([^"]+\.js)"[^>]*\stype="module"/g;
const BASE_TAG = /<base\b[^>]*>/;

/** The files of `roots` and everything they import at once; what they load later stays out. */
function withImports(roots, outputs) {
  const found = new Set(roots);
  for (const name of found) {
    if (!outputs[name]) throw new Error(`[preload] ${name} is not in the build stats`);
    for (const { path, kind } of outputs[name].imports ?? [])
      if (kind === 'import-statement' && outputs[path]) found.add(path);
  }
  return found;
}

function fileOf(entry, outputs) {
  const name = Object.keys(outputs).find(
    (file) => file.endsWith('.js') && outputs[file].entryPoint === entry,
  );
  if (!name) throw new Error(`[preload] no file in the build for ${entry}`);
  return name;
}

/** The page with both lists. A page that already has them comes back as it is. */
export function addPreloads(html, { outputs }, homeEntries = HOME_ENTRIES) {
  if (html.includes(HOME_MARK)) return html;
  const scripts = [...html.matchAll(MODULE_SCRIPT)].map(([, src]) => src);
  if (scripts.length === 0) throw new Error('[preload] no module script in index.html');
  if (!BASE_TAG.test(html)) throw new Error('[preload] no <base> in index.html');
  const entry = withImports(scripts, outputs);
  const home = withImports(
    homeEntries.map((file) => fileOf(file, outputs)),
    outputs,
  );
  const links = [...entry].map((name) => `<link rel="modulepreload" href="${name}">`).join('');
  const rest = [...home].filter((name) => !entry.has(name)).join(' ');
  // After <base>, which these addresses are relative to, and before the long inline styles.
  return html.replace(
    BASE_TAG,
    (base) => `${base}${links}<meta name="${HOME_MARK}" content="${rest}">`,
  );
}

async function main(script) {
  const dist = join(dirname(script), '..', 'dist', 'web');
  const indexFile = join(dist, 'browser', 'index.html');
  const stats = JSON.parse(await readFile(join(dist, 'browser-stats.json'), 'utf8'));
  const html = addPreloads(await readFile(indexFile, 'utf8'), stats);
  await writeFile(indexFile, html);
  const home = new RegExp(`${HOME_MARK}" content="([^"]*)"`).exec(html)[1].split(' ').length;
  console.log(`[preload] ${home} files of Início asked for together`);
}

const script = process.argv[1] ?? '';
if (basename(script) === 'preload-modules.mjs') void main(script);
