// Tests for the argument check of run-single-suite.sh. No suite is started: every call passes --check.
// On Windows, WORKFLOW_TEST_BASH can point to the bash of Git when another one comes first on the PATH.
// Usage: node --test .github/scripts/run-single-suite.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const parts = JSON.parse(readFileSync(new URL('./api-partitions.json', import.meta.url), 'utf8')).parts.map(({ name }) => name);

/** Runs the check from the folder of the script, so the path has no drive letter for bash to translate. */
function check(...args) {
  const result = spawnSync(process.env.WORKFLOW_TEST_BASH || 'bash', ['run-single-suite.sh', '--check', ...args], {
    cwd: here,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.ifError(result.error);
  return result;
}

function assertAccepted(...args) {
  const { status, stdout, stderr } = check(...args);
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: '', stderr: '' });
}

function assertRefused(args, message) {
  const { status, stdout } = check(...args);
  assert.equal(status, 1);
  assert.ok(stdout.startsWith(`::error::${message}`), `unexpected output: ${stdout}`);
}

describe('run-single-suite.sh --check', () => {
  for (const suite of ['web-unit', 'e2e', 'agent']) {
    test(`accepts ${suite} without a filter`, () => assertAccepted(suite, ''));
  }

  // The first and the last part cover both ends of the list; "rest" is not in the file.
  for (const part of [parts[0], parts.at(-1), 'rest']) {
    test(`accepts api-part with the part ${part}`, () => assertAccepted('api-part', part));
  }

  test('refuses an unknown suite and names the accepted ones', () => {
    assertRefused(['web', ''], 'unknown suite: use api-part, web-unit, e2e or agent.');
  });

  test('refuses api-part without a filter and lists the parts', () => {
    const message = `api-part needs one of these parts as the filter: ${[...parts, 'rest'].join(' ')}`;
    assertRefused(['api-part', ''], message);
    assertRefused(['api-part'], message);
  });
});
