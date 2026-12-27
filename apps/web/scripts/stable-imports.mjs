// Lets an update download only the files that changed. Each file of the build imports the others by their hashed names, so
// one changed word renames every file that leads to it. With this step on, the files import each other by a stable name,
// taken from the source files and never from the content, and an import map in index.html gives the hashed name of each one.
//
// Off by default: the `build` script of package.json passes `off`; change it to `on` to turn this on, and back to undo it.
// STABLE_IMPORTS=on or off decides for one build. Runs after `ng build --stats-json` and before build-sw.mjs, which lists the
// final names.
//
// The open page asks the new worker for its module scripts to know whether it is still current (sw-shell.ts and
// page-freshness.ts). A change in a screen no longer renames main, so the page also loads an empty module, the mark of the
// version, whose name comes from the map: it changes whenever any imported file does.
//
// The page needs the content policy that allows the text of the map (SecurityHeaders.cs, ADR 0014).
import { createHash } from 'node:crypto';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const HASHED = /^(main|polyfills|chunk)-[\w-]{8}\.js$/;
const REFERENCE = /(?:main|polyfills|chunk)-[\w-]{8}\.js/g;
const IMPORT = /\b(from|import\(?)(["'`])\.\/((?:main|polyfills|chunk)-[\w-]{8}\.js)\2/g;
/** Older browsers refuse a map that comes after any module started to load, a preload included. */
const FIRST_MODULE = /<script[^>]*\stype="module"|<link[^>]*\srel="modulepreload"/;
const MAP_MARK = '<script type="importmap">';

/** Eight characters from 0-9 and A-Z: the shape `PwaCachePolicy` and `retained-assets.mjs` accept for every kind of file. */
function shortHash(text) {
  const digest = createHash('sha256').update(text).digest('hex');
  return BigInt(`0x${digest}`).toString(36).toUpperCase().slice(-8);
}

export function hashedName(name, text) {
  return `${HASHED.exec(name)[1]}-${shortHash(text)}.js`;
}

/** An entry point is one file whatever it bundles; a shared chunk is the list of its source files. */
function stableName(name, stats) {
  const output = stats.outputs[name];
  if (!output) throw new Error(`[imports] ${name} is not in the build stats`);
  const sources = output.entryPoint
    ? `entry ${output.entryPoint}`
    : Object.keys(output.inputs).sort().join('\n');
  return `~${shortHash(sources)}`;
}

/** `files` has the text of each hashed script by name. Returns the new texts, the page and the new name of each file. */
export function stabilize({ html, files, stats }) {
  if (html.includes(MAP_MARK)) return { html, files, renames: new Map() };
  const stable = new Map();
  for (const name of files.keys()) stable.set(name, stableName(name, stats));
  if (new Set(stable.values()).size !== stable.size)
    throw new Error('[imports] two files got the same stable name');

  const imported = new Set();
  const renames = new Map();
  const result = new Map();
  for (const [name, text] of files) {
    const rewritten = text.replace(IMPORT, (all, keyword, quote, target) => {
      if (!stable.has(target)) return all;
      imported.add(target);
      return `${keyword}${quote}${stable.get(target)}${quote}`;
    });
    const left = rewritten.match(REFERENCE)?.find((reference) => stable.has(reference));
    if (left) throw new Error(`[imports] ${name} still names ${left}`);
    renames.set(name, hashedName(name, rewritten));
    result.set(renames.get(name), rewritten);
  }

  const imports = Object.fromEntries(
    [...imported].map((name) => [stable.get(name), `./${renames.get(name)}`]).sort(),
  );
  const page = html.replace(REFERENCE, (name) => renames.get(name) ?? name);
  const at = page.search(FIRST_MODULE);
  if (at < 0) throw new Error('[imports] no module script in index.html');
  const map = JSON.stringify({ imports });
  const mark = `chunk-${shortHash(map)}.js`;
  result.set(mark, 'export {};\n');
  // `async`: the app does not wait for the mark.
  const head = `${MAP_MARK}${map}</script><script src="${mark}" type="module" async></script>`;
  return { html: page.slice(0, at) + head + page.slice(at), files: result, renames };
}

/** Rewrites a build in place; `statsFile` is what `ng build --stats-json` wrote for it. */
export async function stabilizeFolder(folder, statsFile) {
  const names = (await readdir(folder)).filter((name) => HASHED.test(name));
  const files = new Map(
    await Promise.all(
      names.map(async (name) => [name, await readFile(join(folder, name), 'utf8')]),
    ),
  );
  const html = await readFile(join(folder, 'index.html'), 'utf8');
  const stats = JSON.parse(await readFile(statsFile, 'utf8'));
  const result = stabilize({ html, files, stats });
  if (result.renames.size === 0) return result.renames;
  await Promise.all(names.map((name) => rm(join(folder, name))));
  await Promise.all([...result.files].map(([name, text]) => writeFile(join(folder, name), text)));
  await writeFile(join(folder, 'index.html'), result.html);
  return result.renames;
}

export function isEnabled(argument, env) {
  const value = env.STABLE_IMPORTS ?? argument;
  if (value !== 'on' && value !== 'off') throw new Error('[imports] say on or off');
  return value === 'on';
}

async function main(script) {
  if (!isEnabled(process.argv[2], process.env)) {
    console.log('[imports] off: the files import each other by their hashed names');
    return;
  }
  const dist = join(dirname(script), '..', 'dist', 'web');
  const renames = await stabilizeFolder(join(dist, 'browser'), join(dist, 'browser-stats.json'));
  console.log(`[imports] ${renames.size} files import each other by a stable name`);
}

// No `import.meta` and no `await` out here: the end-to-end tests load this file as CommonJS.
const script = process.argv[1] ?? '';
if (basename(script) === 'stable-imports.mjs') void main(script);
