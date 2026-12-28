import assert from 'node:assert/strict';
import test from 'node:test';
import { CURRENT_POOL, listSpecs, planRuns, poolFiles, uncovered } from './unit-pools.mjs';

const specs = ['app/a.spec.ts', 'app/b.spec.ts', 'app/zip/c.spec.ts', 'app/zip/d.spec.ts'];
const listed = ['app/b.spec.ts', 'app/zip/d.spec.ts'];

test('the full run leaves the listed files to the current pool', () => {
  assert.deepEqual(planRuns(specs, listed), {
    vmThreads: ['--exclude', 'app/b.spec.ts', '--exclude', 'app/zip/d.spec.ts'],
    current: ['--include', 'app/b.spec.ts', '--include', 'app/zip/d.spec.ts'],
  });
});

test('a listed file that does not exist stops the run', () => {
  assert.throws(() => poolFiles(specs, ['app/gone.spec.ts']), /app\/gone\.spec\.ts/);
});

test('a glob that matches nothing stops the run', () => {
  assert.throws(() => poolFiles(specs, ['app/b.spec.ts', 'app/gone.*.spec.ts']), {
    message: 'Listed in CURRENT_POOL but not found: app/gone.*.spec.ts',
  });
});

test('a file that matches a glob of the list runs only in the current pool', () => {
  const parts = ['app/a.spec.ts', 'app/page.import.spec.ts', 'app/page.spec.ts'];
  const files = poolFiles(parts, ['app/page*.spec.ts', 'app/page.spec.ts']);
  assert.deepEqual(files, ['app/page.import.spec.ts', 'app/page.spec.ts']);
  assert.deepEqual(planRuns(parts, files, ['src/app/page.import.spec.ts']), {
    vmThreads: null,
    current: ['--include', 'app/page.import.spec.ts'],
  });
  assert.deepEqual(planRuns(parts, files), {
    vmThreads: ['--exclude', 'app/page.import.spec.ts', '--exclude', 'app/page.spec.ts'],
    current: ['--include', 'app/page.import.spec.ts', '--include', 'app/page.spec.ts'],
  });
});

test('a named file runs only in its own pool', () => {
  assert.equal(planRuns(specs, listed, ['src/app/a.spec.ts']).current, null);
  assert.deepEqual(planRuns(specs, listed, ['src/app/b.spec.ts']), {
    vmThreads: null,
    current: ['--include', 'app/b.spec.ts'],
  });
});

test('a folder or a glob is divided between the pools', () => {
  for (const include of ['src/app/zip', 'app/zip/', '**/zip/*.spec.ts']) {
    const { vmThreads, current } = planRuns(specs, listed, [include]);
    assert.deepEqual(vmThreads.slice(-2), ['--include', include]);
    assert.deepEqual(current, ['--include', 'app/zip/d.spec.ts']);
  }
});

test('a filter that matches nothing stops the run', () => {
  assert.throws(() => planRuns(specs, listed, ['app/nothing.spec.ts']), /app\/nothing\.spec\.ts/);
});

test('a spec file that no run reported is named', () => {
  assert.deepEqual(uncovered(specs, specs), []);
  assert.deepEqual(uncovered(specs, specs.slice(1)), ['app/a.spec.ts']);
});

test('every entry of the list matches a file in the sources', () => {
  assert.doesNotThrow(() => poolFiles(listSpecs(), CURRENT_POOL));
});

test('every part of a split file goes to the current pool', () => {
  const sources = listSpecs();
  const files = poolFiles(sources, CURRENT_POOL);
  const parts = sources.filter((file) => /\/(pwa-update\.|video-inbox\.page)/.test(file));
  assert.ok(parts.length > 2);
  assert.deepEqual(uncovered(parts, files), []);
});

test('every spec file runs exactly once', () => {
  const sources = listSpecs();
  const { vmThreads, current } = planRuns(sources, poolFiles(sources, CURRENT_POOL));
  const names = (args, flag) => args.filter((_, index) => args[index - 1] === flag);
  const excluded = names(vmThreads, '--exclude');
  const ran = [
    ...sources.filter((file) => !excluded.includes(file)),
    ...names(current, '--include'),
  ];
  assert.deepEqual(ran.sort(), sources);
});
