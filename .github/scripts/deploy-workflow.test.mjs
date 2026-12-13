// Tests for the CI re-check conditions of deploy.yml, evaluated the way a partial re-run sees them: the outputs of the
// version job come from the first attempt, the repository variables are read again.
// Usage: node --test .github/scripts/deploy-workflow.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8').replace(/\r\n/g, '\n');

function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `deploy.yml has the ${name} job`);
  const next = workflow.slice(start + 1).search(/\n {2}[A-Za-z_-]+:\n/);
  return workflow.slice(start, next < 0 ? undefined : start + 1 + next);
}

/** The step (text from its "- " line) that contains the marker, and the step right before it. */
function stepAndPrevious(text, marker) {
  const at = text.indexOf(marker);
  assert.ok(at >= 0, `found ${marker}`);
  const start = text.lastIndexOf('\n      - ', at);
  const previous = text.lastIndexOf('\n      - ', start - 1);
  const end = text.indexOf('\n      - ', at);
  return { step: text.slice(start, end < 0 ? undefined : end), previous: text.slice(previous, start) };
}

function condition(step) {
  const match = step.match(/^ {8}if: (.+)$/m);
  assert.ok(match, `the step has an if:\n${step}`);
  return match[1].trim();
}

/** Evaluates the small subset of GitHub expressions these conditions use (strings, ==, !=, ||, &&, parentheses). */
function evaluate(expression, context) {
  let js = expression.replace(/\b(vars|needs)(\.[A-Za-z_][\w-]*)+/g, (path) => JSON.stringify(context[path] ?? ''));
  js = js.replace(/'([^']*)'/g, (_, text) => JSON.stringify(text)).replace(/([!=])=/g, '$1==');
  assert.match(js, /^(\s|"[^"]*"|===|!==|\|\||&&|\(|\))+$/, `only literals and operators remain in: ${js}`);
  return Boolean(new Function(`return (${js});`)());
}

const rechecks = [
  ['migrate', 'bash scripts/migrate-all.sh'],
  ['deploy', 'id: hook'],
];

describe('CI re-check after a partial re-run', () => {
  const version = job('version');

  test('the version job records whether it required a green CI for this push', () => {
    const output = version.match(/^ {6}ci_required: \$\{\{ steps\.([\w-]+)\.conclusion == 'success' \}\}$/m);
    assert.ok(output, 'version exposes ci_required from the conclusion of its CI wait');
    const wait = stepAndPrevious(version, `id: ${output[1]}`).step;
    assert.match(wait, /bash \.github\/scripts\/wait-for-ci\.sh/);
  });

  for (const [name, marker] of rechecks) {
    test(`${name}: a push whose first attempt required CI is re-checked whatever the mode is now`, () => {
      const text = job(name);
      assert.match(text, /^ {4}needs: .*\bversion\b/m, `${name} reads the outputs of version`);
      const recheck = stepAndPrevious(text, marker).previous;
      assert.match(recheck, /bash \.github\/scripts\/wait-for-ci\.sh/);
      const when = condition(recheck);
      for (const mode of ['', 'release', 'continuous']) {
        assert.equal(evaluate(when, { 'needs.version.outputs.ci_required': 'true', 'vars.DEPLOY_MODE': mode }), true, `mode '${mode}' now`);
      }
    });

    test(`${name}: release mode without a recorded CI requirement keeps today's behaviour`, () => {
      const when = condition(stepAndPrevious(job(name), marker).previous);
      for (const mode of ['', 'release']) {
        for (const recorded of ['', 'false']) {
          assert.equal(evaluate(when, { 'needs.version.outputs.ci_required': recorded, 'vars.DEPLOY_MODE': mode }), false);
        }
      }
    });
  }

  test('deploy checks out the wait script whenever it re-checks', () => {
    const text = job('deploy');
    const recheck = stepAndPrevious(text, 'id: hook').previous;
    const checkout = stepAndPrevious(text, recheck.trim().split('\n')[0].trim()).previous;
    assert.match(checkout, /uses: actions\/checkout@/);
    assert.equal(condition(checkout), condition(recheck));
  });
});
