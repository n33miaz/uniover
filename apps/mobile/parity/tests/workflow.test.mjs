import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const workflow = read('../../../../.github/workflows/app-parity.yml');

test('the emulator runs the API level that the app targets', () => {
  const [, target] = /targetSdkVersion = (\d+)/.exec(read('../../android/variables.gradle'));
  const levels = [
    /api_level:\s+description:[^\n]*\s+default: '(\d+)/.exec(workflow)[1],
    /api-level: \$\{\{ inputs\.api_level \|\| '(\d+)/.exec(workflow)[1],
  ];
  assert.deepEqual(levels, [target, target]);
});

test('the check follows the workflow that publishes the APK', () => {
  const [, name] = /^name: (.+)$/m.exec(read('../../../../.github/workflows/app-android.yml'));
  assert.ok(workflow.includes(`workflows: [${name.trim()}]`));
});
