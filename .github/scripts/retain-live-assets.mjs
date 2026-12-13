// Keeps, in the new image, the hashed files of the PWA build that is live while the image is built.
//
// The release retention (apps/web/scripts/retained-assets.mjs) keeps the files of the last published releases and skips the
// VERSION being built. A continuous deploy keeps the VERSION of the last release, so that rule skips exactly the build an
// open tab may be using, and a continuous build never has a release artifact of its own. The build that is live is the one
// every open tab loaded (or a newer one), so the image also copies its hashed files: the live sw.js lists all of them in
// its precache manifest and the live site serves them.
//
//   node retain-live-assets.mjs --url https://address --out <folder> --rules <retained-assets.mjs>
//
// Best effort, like the release retention: the build never fails because of it. Each problem is logged with the AVISO
// prefix. An empty --url turns it off. Files that already exist in <folder> are kept (same name, same content).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The free plan may be asleep: the first answer can take a while. */
export const SW_TIMEOUT_MS = 90_000;
export const REQUEST_TIMEOUT_MS = 30_000;
export const MAX_SW_BYTES = 4 * 1024 * 1024;
/** Same ceilings as the release artifact (MAX_FILES, MAX_ARCHIVE_BYTES in retained-assets.mjs). */
export const MAX_FILES = 2000;
export const MAX_BYTES = 32 * 1024 * 1024;

/** Root-level names quoted in the service worker that match the hashed-file rule, in order, without duplicates. */
export function liveHashedNames(swText, hashedAsset) {
  const names = [];
  for (const match of String(swText).matchAll(/["']([A-Za-z0-9_.-]+\.(?:js|css))["']/g)) {
    const name = match[1];
    if (hashedAsset.test(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

async function get(url, { fetchImpl, timeoutMs }) {
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const type = response.headers.get('content-type') ?? '';
  if (/text\/html/i.test(type)) throw new Error('answered with an html page');
  return Buffer.from(await response.arrayBuffer());
}

export async function retainLive({
  url,
  outDir,
  hashedAsset,
  fetchImpl = globalThis.fetch,
  log = console.log,
  swTimeoutMs = SW_TIMEOUT_MS,
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  const result = { ok: true, files: 0 };
  const fail = (message) => {
    log(`AVISO live retention: ${message}`);
    result.ok = false;
  };
  const base = String(url ?? '').trim().replace(/\/+$/, '');
  if (!base) {
    log('Live retention off (empty RETAIN_LIVE_URL).');
    return result;
  }

  let names;
  try {
    const sw = await get(`${base}/sw.js`, { fetchImpl, timeoutMs: swTimeoutMs });
    if (sw.length > MAX_SW_BYTES) throw new Error(`sw.js too large (${sw.length} bytes)`);
    names = liveHashedNames(sw.toString('utf8'), hashedAsset);
  } catch (error) {
    fail(`could not read ${base}/sw.js (${error?.message ?? error}); the image keeps only the release retention.`);
    return result;
  }
  if (names.length === 0) {
    fail(`${base}/sw.js lists no hashed file; the image keeps only the release retention.`);
    return result;
  }
  if (names.length > MAX_FILES) {
    fail(`${base}/sw.js lists ${names.length} files, above ${MAX_FILES}; only the first ${MAX_FILES} are kept.`);
    names = names.slice(0, MAX_FILES);
  }

  mkdirSync(outDir, { recursive: true });
  let bytes = 0;
  for (const name of names) {
    const target = join(outDir, name);
    if (existsSync(target)) continue;
    try {
      const body = await get(`${base}/${name}`, { fetchImpl, timeoutMs });
      if (bytes + body.length > MAX_BYTES) {
        fail(`stopped at ${name}: the live files pass ${MAX_BYTES} bytes.`);
        break;
      }
      writeFileSync(target, body, { flag: 'wx' });
      bytes += body.length;
      result.files++;
    } catch (error) {
      fail(`${name} skipped (${error?.message ?? error}).`);
    }
  }
  log(`Live retention: ${result.files} file(s) copied from ${base} (${names.length} listed in sw.js).`);
  return result;
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith('--') || i + 1 >= argv.length) throw new Error(`invalid argument: ${argv[i]}`);
    options[argv[i].slice(2)] = argv[i + 1];
  }
  return options;
}

/** Always 0 except for a usage error: the build never depends on the live site. */
export async function main(argv, { log = console.log, errorLog = console.error } = {}) {
  let options;
  try {
    options = parseArgs(argv);
    if (options.url === undefined || !options.out || !options.rules) throw new Error('missing --url, --out or --rules');
  } catch (error) {
    errorLog(`${error.message}\nusage: --url https://address --out <folder> --rules <retained-assets.mjs>`);
    return 2;
  }
  const { HASHED_ASSET } = await import(pathToFileURL(resolve(options.rules)).href);
  await retainLive({ url: options.url, outDir: options.out, hashedAsset: HASHED_ASSET, log });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
