import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The rule lives in one place, shared with the build of the APK.
const guard = fileURLToPath(
  new URL('../../../../.github/scripts/app-android/check-apk.sh', import.meta.url),
);
const apk = process.env.APK;

test('the APK carries no file of the web build', { skip: !apk && 'APK is not set' }, () => {
  const { status, stdout, stderr } = spawnSync('bash', [guard, apk], { encoding: 'utf8' });
  assert.equal(status, 0, stdout + stderr);
});
