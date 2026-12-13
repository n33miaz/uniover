// Keeps, in the new image, the hashed files of the PWA build that is live while the image is built. A continuous deploy keeps
// the VERSION of the last release, so the release retention (apps/web/scripts/retained-assets.mjs) skips exactly the build an
// open tab may be using, and a continuous build has no release artifact. The live sw.js lists every hashed file of the live
// build in its precache manifest, and the live site serves them.
//
//   node retain-live-assets.mjs --url https://address --out <folder> --rules <retained-assets.mjs>
//
// Best effort, like the release retention: never fails the build, logs each problem with the AVISO prefix. An empty --url
// turns it off. The name rule and the ceilings come from --rules (HASHED_ASSET, MAX_FILES, MAX_ARCHIVE_BYTES).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The free plan may be asleep: the first answer can take a while. */
export const SW_TIMEOUT_MS = 90_000;
export const REQUEST_TIMEOUT_MS = 30_000;

/** Root-level names quoted in the service worker that match the hashed-file rule, in order, without duplicates. */
export function liveHashedNames(swText, hashedAsset) {
  const names = String(swText).matchAll(/["']([A-Za-z0-9_.-]+\.(?:js|css))["']/g);
  return [...new Set([...names].map((match) => match[1]).filter((name) => hashedAsset.test(name)))];
}

async function get(url, fetchImpl, timeoutMs) {
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (/text\/html/i.test(response.headers.get('content-type') ?? '')) throw new Error('answered with an html page');
  return Buffer.from(await response.arrayBuffer());
}

export async function retainLive({ url, outDir, rules, fetchImpl = globalThis.fetch, log = console.log }) {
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
    const sw = await get(`${base}/sw.js`, fetchImpl, SW_TIMEOUT_MS);
    if (sw.length > rules.MAX_ARCHIVE_BYTES) throw new Error(`sw.js too large (${sw.length} bytes)`);
    names = liveHashedNames(sw.toString('utf8'), rules.HASHED_ASSET).slice(0, rules.MAX_FILES);
  } catch (error) {
    fail(`could not read ${base}/sw.js (${error?.message ?? error}); only the release retention applies.`);
    return result;
  }
  if (names.length === 0) fail(`${base}/sw.js lists no hashed file; only the release retention applies.`);
  mkdirSync(outDir, { recursive: true });
  let bytes = 0;
  for (const name of names) {
    const target = join(outDir, name);
    if (existsSync(target)) continue;
    try {
      const body = await get(`${base}/${name}`, fetchImpl, REQUEST_TIMEOUT_MS);
      if ((bytes += body.length) > rules.MAX_ARCHIVE_BYTES) {
        fail(`stopped at ${name}: the live files pass ${rules.MAX_ARCHIVE_BYTES} bytes.`);
        break;
      }
      writeFileSync(target, body, { flag: 'wx' });
      result.files++;
    } catch (error) {
      fail(`${name} skipped (${error?.message ?? error}).`);
    }
  }
  log(`Live retention: ${result.files} file(s) copied from ${base} (${names.length} listed in sw.js).`);
  return result;
}

/** Always 0 except for a usage error (2): the build never depends on the live site. */
export async function main(argv, { log = console.log, errorLog = console.error } = {}) {
  const options = {};
  for (let i = 0; i + 1 < argv.length; i += 2) if (argv[i].startsWith('--')) options[argv[i].slice(2)] = argv[i + 1];
  if (options.url === undefined || !options.out || !options.rules) {
    errorLog('usage: --url https://address --out <folder> --rules <retained-assets.mjs>');
    return 2;
  }
  const rules = await import(pathToFileURL(resolve(options.rules)).href);
  await retainLive({ url: options.url, outDir: options.out, rules, log });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
