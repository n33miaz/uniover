// Runs the unit tests in two pools, one after the other: every file in `vmThreads`, which creates the browser
// environment once per worker, except the files of CURRENT_POOL, which stay in the default pool.
// Usage: node scripts/unit-pools.mjs [--include <file, folder or glob>]...
import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const web = fileURLToPath(new URL('..', import.meta.url));
const src = path.join(web, 'src');
const posix = (file) => file.replaceAll('\\', '/');

/**
 * Files that `vmThreads` cannot run: they redefine `location` or `window`, or need what the pool does not offer.
 * An entry is a name or a glob; a part taken out of a listed file has to keep the first name of that file.
 */
export const CURRENT_POOL = [
  'app/core/auth/auth-api.spec.ts',
  'app/core/pwa/module-launch-home.spec.ts',
  'app/core/pwa/pwa-update.*.spec.ts',
  'app/core/pwa/sw-precache.spec.ts',
  'app/modules/videos/instagram-export-zip.spec.ts',
  'app/modules/videos/video-inbox.page*.spec.ts',
  'app/modules/videos/zip-reader.spec.ts',
];

const VM_THREADS = ['--runner-config', 'vitest.vm-threads.config.ts'];
// Out of `npm test`, which does not isolate the files (see `exclude` in angular.json).
const PROBES = ['a', 'b', 'channel'].map((name) => `testing/isolation-probe-${name}.spec.ts`);

export const listSpecs = () => globSync('**/*.{spec,test}.ts', { cwd: src }).map(posix).sort();

const flags = (name, values) => values.flatMap((value) => [name, value]);

/** The spec files that the entries of CURRENT_POOL match, each one once. */
export function poolFiles(specs, entries) {
  const gone = entries.filter(
    (entry) => !specs.some((file) => path.posix.matchesGlob(file, entry)),
  );
  if (gone.length) throw new Error(`Listed in CURRENT_POOL but not found: ${gone.join(', ')}`);
  return specs.filter((file) => entries.some((entry) => path.posix.matchesGlob(file, entry)));
}

/** Arguments of each run, or null for a run without files. Paths are relative to `src`. */
export function planRuns(specs, listed, includes = []) {
  const matches = (include) => {
    const pattern = posix(include)
      .replace(/^(\.\/)?(src\/)?/, '')
      .replace(/\/$/, '');
    return specs.filter(
      (file) => file.startsWith(`${pattern}/`) || path.posix.matchesGlob(file, pattern),
    );
  };
  // `ng test` ignores --exclude for a file given by name, so a name goes only to the run that owns it.
  const forVm = includes.filter((include) => {
    const found = matches(include);
    if (!found.length) throw new Error(`No spec file matches ${include}`);
    return found.some((file) => !listed.includes(file));
  });
  const forCurrent = includes.length
    ? listed.filter((file) => includes.some((include) => matches(include).includes(file)))
    : listed;

  return {
    vmThreads:
      includes.length && !forVm.length
        ? null
        : [...flags('--exclude', listed), ...flags('--include', forVm)],
    current: forCurrent.length ? flags('--include', forCurrent) : null,
  };
}

export const uncovered = (specs, ran) => specs.filter((file) => !ran.includes(file));

/** Runs `ng test` and returns whether it passed and what it reported. */
function runTests(args, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unit-pools-'));
  const report = path.join(dir, 'report.json');
  const reporters = ['default', 'json', ...(process.env.GITHUB_ACTIONS ? ['github-actions'] : [])];
  try {
    const { status } = spawnSync(
      process.execPath,
      [
        path.join(web, 'node_modules/@angular/cli/bin/ng.js'),
        ...['test', '--no-watch', '--isolate', '--output-file', report],
        ...flags('--reporters', reporters),
        ...args,
      ],
      { cwd: web, stdio: 'inherit', env: { ...process.env, ...env } },
    );
    if (status !== 0) process.exitCode = 1;
    const { numTotalTests, testResults } = JSON.parse(readFileSync(report, 'utf8'));
    return {
      tests: numTotalTests,
      files: testResults.map(({ name }) => posix(path.relative(src, name))),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const { include = [] } = parseArgs({
    options: { include: { type: 'string', multiple: true } },
  }).values;
  const specs = listSpecs();
  const { vmThreads, current } = planRuns(specs, poolFiles(specs, CURRENT_POOL), include);

  // One worker, so that the second probe runs where the first one left its marks.
  if (!include.length) {
    runTests([...VM_THREADS, ...flags('--include', PROBES)], { VITEST_MAX_WORKERS: '1' });
  }
  const runs = [vmThreads && runTests([...VM_THREADS, ...vmThreads]), current && runTests(current)];
  const ran = runs.filter(Boolean);
  const files = ran.flatMap((run) => run.files);
  console.log(`${ran.reduce((sum, run) => sum + run.tests, 0)} tests in ${files.length} files`);

  const missing = include.length ? [] : uncovered(specs, files);
  if (missing.length) throw new Error(`No run covered: ${missing.join(', ')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
