// Tests of the tv-launcher job of nightly.yml: it writes the Gradle cache on develop, and a dependency download that fails
// for a moment (HTTP 429 or 5xx) is retried before the unit tests, which run once.
// Usage: node --test .github/scripts/nightly-tv-launcher.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const path = join(dirname(fileURLToPath(import.meta.url)), '../workflows/nightly.yml');
const workflow = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '');
const job = workflow.split(/^  tv-launcher:\n/m)[1].split(/^  [\w-]+:\n/m)[0];
const steps = job.split(/^ {6}- /m).slice(1);
const download = steps.findIndex((step) => step.includes(':app:robolectricRuntime'));
const tests = steps.findIndex((step) => step.includes('testDebugUnitTest\n'));

/** The block script of a `run: |` step. */
const script = (step) => step.split(/^ {8}run: \|\n/m)[1].replace(/^ {10}/gm, '');

/** Runs the download step with a Gradle that fails the first `failures` calls; `sleep` only records the wait. */
function runDownload(failures) {
  const stubs = `calls=0
sleep() { echo "wait $1"; }
gradlew() { calls=$((calls + 1)); echo "gradle $*" >&2; [ "$calls" -gt ${failures} ]; }
`;
  const body = script(steps[download]).replaceAll('./gradlew', 'gradlew');
  const result = spawnSync('bash', ['-e', '-c', stubs + body], { encoding: 'utf8' });
  return {
    status: result.status,
    waits: [...result.stdout.matchAll(/^wait (\d+)$/gm)].map((match) => Number(match[1])),
    calls: [...result.stderr.matchAll(/^gradle (.*)$/gm)].map((match) => match[1]),
  };
}

test('tv-launcher writes the Gradle cache on develop only', () => {
  const setup = steps.find((step) => step.includes('gradle/actions/setup-gradle@'));
  assert.match(setup, /^ {10}cache-read-only: \$\{\{ github\.ref != 'refs\/heads\/develop' \}\}$/m);
});

test('tv-launcher retries the dependency download with a growing wait before the unit tests', () => {
  assert.ok(download >= 0, 'no step downloads :app:robolectricRuntime');
  assert.ok(download < tests, 'the download comes after the unit tests');

  const recovered = runDownload(2);
  assert.equal(recovered.status, 0);
  assert.deepEqual(recovered.waits, [0, 30, 90]);
  for (const call of recovered.calls) {
    assert.match(call, /:app:robolectricRuntime :app:compileDebugUnitTestSources$/);
  }

  const exhausted = runDownload(4);
  assert.equal(exhausted.status, 1);
  assert.deepEqual(exhausted.waits, [0, 30, 90, 180]);
  assert.equal(exhausted.calls.length, 4);
});

test('tv-launcher runs the unit tests once, without a retry', () => {
  assert.equal(job.match(/testDebugUnitTest\n/g).length, 1);
  assert.match(steps[tests], /^ {8}run: \.\/gradlew --no-daemon testDebugUnitTest$/m);
});
