import assert from 'node:assert/strict';
import test from 'node:test';
import { CURRENT_POOL, listSpecs, planRuns, uncovered } from './unit-pools.mjs';

const specs = ['app/a.spec.ts', 'app/b.spec.ts', 'app/zip/c.spec.ts', 'app/zip/d.spec.ts'];
const listed = ['app/b.spec.ts', 'app/zip/d.spec.ts'];

test('the full run leaves the listed files to the current pool', () => {
  assert.deepEqual(planRuns(specs, listed), {
    vmThreads: ['--exclude', 'app/b.spec.ts', '--exclude', 'app/zip/d.spec.ts'],
    current: ['--include', 'app/b.spec.ts', '--include', 'app/zip/d.spec.ts'],
  });
});

test('a listed file that does not exist stops the run', () => {
  assert.throws(() => planRuns(specs, ['app/gone.spec.ts']), /app\/gone\.spec\.ts/);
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

test('every listed file exists in the sources', () => {
  assert.doesNotThrow(() => planRuns(listSpecs(), CURRENT_POOL));
});
