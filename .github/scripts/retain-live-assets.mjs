// Keeps, in the new image, the hashed files of the PWA build that is live while the image is built: a continuous deploy keeps
// the VERSION of the last release, so the release retention (apps/web/scripts/retained-assets.mjs) skips exactly the build an
// open tab may be using. The live sw.js lists every hashed file of that build with its Workbox revision (md5 of the bytes).
//
//   node retain-live-assets.mjs --url https://address --out <folder> --rules <retained-assets.mjs> [--seconds 180]
//
// Best effort: never fails the build, logs each problem with the AVISO prefix; an empty --url turns it off. Name rule and
// ceilings come from --rules. A file is kept only when a 200 answer of its type matches the revision the manifest gives it
// (it is served as immutable); it is written under a temporary name and renamed once complete. All within one time budget
// (--seconds), so a stalled live site cannot hold the build.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The free plan may be asleep: the first answer can take a while. */
export const SW_TIMEOUT_MS = 90_000;
export const REQUEST_TIMEOUT_MS = 30_000;
export const TOTAL_BUDGET_MS = 180_000;
const TYPES = { js: /javascript/i, css: /^text\/css\b/i };
const ENTRY = /\{[^{}]*\}/g;
const URL_FIELD = /["']url["']\s*:\s*["']([^"']*)["']/;
const REVISION_FIELD = /["']revision["']\s*:\s*["']([0-9a-f]{32})["']/;

const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');

/**
 * Root-level hashed files of the Workbox precache list, in order, without duplicates, each with its md5 revision (null when
 * the entry has none). Stops at maxFiles names: nothing past the cap is extracted.
 */
export function liveManifest(swText, hashedAsset, maxFiles) {
  const entries = new Map();
  for (const [entry] of String(swText).matchAll(ENTRY)) {
    if (entries.size >= maxFiles) break;
    const name = URL_FIELD.exec(entry)?.[1];
    if (!name || entries.has(name) || !hashedAsset.test(name)) continue;
    entries.set(name, REVISION_FIELD.exec(entry)?.[1] ?? null);
  }
  return [...entries].map(([name, revision]) => ({ name, revision }));
}

/** The whole body of a 200 answer of the expected type, read up to maxBytes and before the deadline; anything else throws. */
async function get(url, { fetchImpl, timeoutMs, deadline, maxBytes }) {
  const left = deadline - Date.now();
  if (left <= 0) throw new Error('time budget spent');
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(Math.min(timeoutMs, left)) });
  try {
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    const type = response.headers.get('content-type') ?? '';
    if (!TYPES[url.slice(url.lastIndexOf('.') + 1)].test(type)) throw new Error(`unexpected type '${type}'`);
    const chunks = [];
    let size = 0;
    // A body cut short of its Content-Length or by the timeout makes the read throw; the ceiling stops the read itself.
    for await (const chunk of response.body ?? []) {
      if ((size += chunk.length) > maxBytes) throw new Error(`more than ${maxBytes} bytes`);
      chunks.push(chunk);
    }
    if (size === 0) throw new Error('empty body');
    return Buffer.concat(chunks);
  } catch (error) {
    // A refused answer never keeps its connection: the body is cancelled whether or not it was read.
    await response.body?.cancel().catch(() => {});
    throw error;
  }
}

export async function retainLive({
  url,
  outDir,
  rules,
  fetchImpl = globalThis.fetch,
  log = console.log,
  budgetMs = TOTAL_BUDGET_MS,
  writeFile = writeFileSync,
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
  const deadline = Date.now() + budgetMs;
  const read = (name, timeoutMs, maxBytes) => get(`${base}/${name}`, { fetchImpl, timeoutMs, deadline, maxBytes });
  let listed;
  try {
    const sw = await read('sw.js', SW_TIMEOUT_MS, rules.MAX_ARCHIVE_BYTES);
    listed = liveManifest(sw.toString('utf8'), rules.HASHED_ASSET, rules.MAX_FILES);
  } catch (error) {
    fail(`could not read ${base}/sw.js (${error?.message ?? error}); only the release retention applies.`);
    return result;
  }
  if (listed.length === 0) fail(`${base}/sw.js lists no hashed file; only the release retention applies.`);
  const names = listed.filter((entry) => entry.revision);
  // Angular's file hash cannot be checked against the bytes: without a revision the file is refused.
  if (names.length < listed.length) fail(`${listed.length - names.length} file(s) listed without a revision skipped.`);
  mkdirSync(outDir, { recursive: true });
  let bytes = 0;
  for (const { name, revision } of names) {
    const target = join(outDir, name);
    const partial = `${target}.partial`;
    if (existsSync(target) || existsSync(partial)) continue;
    if (Date.now() >= deadline) {
      fail(`stopped at ${name}: the time budget of ${budgetMs} ms is spent.`);
      break;
    }
    let written = false;
    try {
      const body = await read(name, REQUEST_TIMEOUT_MS, rules.MAX_ARCHIVE_BYTES - bytes);
      bytes += body.length;
      if (md5(body) !== revision) throw new Error(`content does not match its manifest revision ${revision}`);
      written = true;
      writeFile(partial, body, { flag: 'wx' });
      if (md5(readFileSync(partial)) !== revision) throw new Error('the written file does not match its revision');
      renameSync(partial, target);
      written = false;
      result.files++;
    } catch (error) {
      fail(`${name} skipped (${error?.message ?? error}).`);
    } finally {
      // Only the temporary file this step created; the final name is never written before the check.
      if (written) {
        try {
          unlinkSync(partial);
        } catch {
          // Already gone or never created.
        }
      }
    }
  }
  log(`Live retention: ${result.files} file(s) copied from ${base} (${listed.length} listed in sw.js).`);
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
  const seconds = Number(options.seconds ?? TOTAL_BUDGET_MS / 1000);
  await retainLive({ url: options.url, outDir: options.out, rules, log, budgetMs: seconds > 0 ? seconds * 1000 : TOTAL_BUDGET_MS });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
