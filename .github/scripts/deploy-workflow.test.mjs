// Tests for the CI re-check conditions of deploy.yml, evaluated the way a partial re-run sees them: the outputs of the
// gate job come from the first attempt, the repository variables are read again.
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
  const version = job('gate');

  test('the gate job records whether it required a green CI for this push', () => {
    const output = version.match(/^ {6}ci_required: \$\{\{ steps\.([\w-]+)\.conclusion == 'success' \}\}$/m);
    assert.ok(output, 'gate exposes ci_required from the conclusion of the step that records it');
    const when = condition(stepAndPrevious(version, `id: ${output[1]}`).step);
    const publish = when.replace("steps.new.outputs.publish == 'true' && ", '');
    assert.notEqual(publish, when, 'the step only runs for a run that publishes');
    for (const [mode, expected] of [['', false], ['release', false], ['continuous', true]]) {
      assert.equal(evaluate(publish, { 'vars.DEPLOY_MODE': mode }), expected, `mode '${mode}'`);
    }
  });

  test('gate does not wait for the CI: migrate does, so the bundle build overlaps the CI run', () => {
    assert.doesNotMatch(version, /wait-for-ci\.sh/);
    const migrate = job('migrate');
    const order = ['bash scripts/build-bundles.sh', 'bash .github/scripts/wait-for-ci.sh', 'bash scripts/migrate-all.sh'];
    const at = order.map((marker) => migrate.indexOf(marker));
    assert.ok(at.every((index) => index >= 0) && at[0] < at[1] && at[1] < at[2], `migrate runs ${order.join(', then ')}`);
    const wait = stepAndPrevious(migrate, 'bash scripts/migrate-all.sh').previous;
    assert.doesNotMatch(wait, /TIMEOUT_MINUTES/, 'the wait in migrate keeps the full default timeout of the CI wait');
    const timeout = Number(migrate.match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]);
    assert.ok(timeout >= 50 + 20, `the migrate job outlives the 50 min wait plus the build (${timeout})`);
  });

  test('migrate builds and applies only what the migration check asks for', () => {
    const migrate = job('migrate');
    const check = migrate.match(/- name: .*\n {8}id: ([\w-]+)\n(?:.*\n)*? {8}run: bash \.github\/scripts\/migrations-changed\.sh/);
    assert.ok(check, 'migrate runs migrations-changed.sh in a step with an id');
    const gated = `steps.${check[1]}.outputs.build == 'true'`;
    for (const marker of ['actions/setup-dotnet@', 'actions/cache@', 'dotnet tool install', 'dotnet restore', 'bash scripts/build-bundles.sh']) {
      assert.equal(condition(stepAndPrevious(migrate, marker).step), gated, `${marker} is gated by the check`);
    }
    assert.equal(condition(stepAndPrevious(migrate, 'bash scripts/migrate-all.sh').step), `${gated} && steps.wait.outputs.superseded != 'true'`);
    assert.ok(migrate.indexOf('migrations-changed.sh') < migrate.indexOf('actions/setup-dotnet@'), 'the check runs before the build');
    const wait = stepAndPrevious(migrate, 'bash scripts/migrate-all.sh').previous;
    assert.doesNotMatch(condition(wait), /steps\./, 'the CI wait runs whether or not there is something to migrate');
  });

  for (const [name, marker] of rechecks) {
    test(`${name}: a push whose first attempt required CI is re-checked whatever the mode is now`, () => {
      const text = job(name);
      assert.match(text, /^ {4}needs: .*\bgate\b/m, `${name} reads the outputs of gate`);
      const recheck = stepAndPrevious(text, marker).previous;
      assert.match(recheck, /bash \.github\/scripts\/wait-for-ci\.sh/);
      const when = condition(recheck);
      for (const mode of ['', 'release', 'continuous']) {
        assert.equal(evaluate(when, { 'needs.gate.outputs.ci_required': 'true', 'vars.DEPLOY_MODE': mode }), true, `mode '${mode}' now`);
      }
    });

    test(`${name}: release mode without a recorded CI requirement keeps today's behaviour`, () => {
      const when = condition(stepAndPrevious(job(name), marker).previous);
      for (const mode of ['', 'release']) {
        for (const recorded of ['', 'false']) {
          assert.equal(evaluate(when, { 'needs.gate.outputs.ci_required': recorded, 'vars.DEPLOY_MODE': mode }), false);
        }
      }
    });
  }

  test('ci-ok of a pull request run publishes the tree it tested, after the green summary, under the name the wait reads', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
    const start = ci.indexOf('\n  ci-ok:\n');
    assert.ok(start >= 0, 'ci.yml has the ci-ok job');
    const ciOk = ci.slice(start);
    const prefix = readFileSync(join(root, '.github/scripts/wait-for-ci.sh'), 'utf8').match(/TREE_ARTIFACT_PREFIX:-([\w-]+)\}/)?.[1];
    assert.equal(prefix, 'ci-ok-tree-');
    const upload = stepAndPrevious(ciOk, 'actions/upload-artifact@').step;
    assert.match(upload, new RegExp(`name: ${prefix}\\$\\{\\{ needs\\.changes\\.outputs\\.tree \\}\\}`));
    assert.match(condition(upload), /^github\.event_name == 'pull_request' && /);
    assert.ok(ciOk.indexOf('- name: Resumir') < ciOk.indexOf('actions/upload-artifact@'), 'the upload comes after the summary');
    assert.match(ci, /^ {6}tree: \$\{\{ steps\.tree\.outputs\.tree \}\}$/m);
    assert.match(ci, /id: tree\n {8}run: echo "tree=\$\(git rev-parse 'HEAD\^\{tree\}'\)" >> "\$GITHUB_OUTPUT"/);
  });

  test('the tree proof is not published for a pull request whose CI skips jobs the push run executes', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
    const ciOk = ci.slice(ci.indexOf('\n  ci-ok:\n'));
    for (const marker of ['tested-tree.txt\n', 'actions/upload-artifact@']) {
      assert.match(condition(stepAndPrevious(ciOk, marker).step), /!startsWith\(github\.head_ref \|\| '', 'release-please--'\)/);
    }
  });

  test('the artifact retention is validated before the upload reads it', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
    const ciOk = ci.slice(ci.indexOf('\n  ci-ok:\n'));
    assert.doesNotMatch(ciOk, /retention-days: \$\{\{ vars\./);
    assert.match(ciOk, /retention-days: \$\{\{ steps\.record\.outputs\.retention \}\}/);
    assert.match(stepAndPrevious(ciOk, 'id: record').step, /\[1-9\]\[0-9\]/);
  });

  test('every poll interval taken from a variable is validated and every sleep stops at the deadline', () => {
    const waits = ['Esperar o ci-ok do commit antes de migrar', 'Reconferir o ci-ok do commit antes do hook', 'Esperar o serviço publicar'];
    for (const marker of waits) {
      const step = stepAndPrevious(workflow, marker).step;
      assert.match(step, /\[\[ ! "\$POLL_SECONDS" =~ \^\[1-9\]\[0-9\]\{0,2\}\$ \]\]/, `${marker} validates POLL_SECONDS`);
    }
    const health = stepAndPrevious(workflow, 'Esperar o serviço publicar').step;
    assert.match(health, /sleep "\$pause"/);
    const wait = readFileSync(join(root, '.github/scripts/wait-for-ci.sh'), 'utf8');
    assert.match(wait, /sleep "\$pause"/);
  });

  test('deploy checks out the wait script whenever it re-checks', () => {
    const text = job('deploy');
    const recheck = stepAndPrevious(text, 'id: hook').previous;
    const checkout = stepAndPrevious(text, recheck.trim().split('\n')[0].trim()).previous;
    assert.match(checkout, /uses: actions\/checkout@/);
    assert.equal(condition(checkout), condition(recheck));
  });

  test('both CI checks take the wait switch from DEPLOY_WAIT_CI, on by default', () => {
    for (const [name, marker] of rechecks) {
      const step = stepAndPrevious(job(name), marker).previous;
      assert.match(step, /^ {10}WAIT_CI: \$\{\{ vars\.DEPLOY_WAIT_CI \|\| 'on' \}\}$/m, `${name} passes WAIT_CI`);
    }
    const calls = workflow.match(/^ +bash \.github\/scripts\/wait-for-ci\.sh$/gm);
    assert.equal(calls.length, rechecks.length, 'no other step calls the script');
  });

  test('DEPLOY_DAST=release keeps the scan out of continuous deploys; every other value scans each deploy', () => {
    const dast = job('dast');
    assert.match(dast, /^ {4}needs: \[deploy, gate\]$/m, 'the condition can only read the outputs of needed jobs');
    const when = dast.match(/^ {4}if: (.+)$/m)[1];
    const runs = (setting, kind, deployed = 'true') =>
      evaluate(when, { 'vars.DEPLOY_DAST': setting, 'needs.gate.outputs.kind': kind, 'needs.deploy.outputs.deployed': deployed });
    for (const [setting, kind, expected] of [
      ['', 'continuous', true], ['', 'release', true],
      ['always', 'continuous', true], ['always', 'release', true],
      ['release', 'continuous', false], ['release', 'release', true],
      ['typo', 'continuous', true],
    ]) {
      assert.equal(runs(setting, kind), expected, `DEPLOY_DAST='${setting}', ${kind} deploy`);
      assert.equal(runs(setting, kind, ''), false, 'nothing was deployed, nothing to scan');
    }
  });

  test('only the alert depends on the scan, so skipping it skips nothing else', () => {
    const dependents = [...workflow.matchAll(/^ {2}([A-Za-z_-]+):\n(?: {4}.*\n)*? {4}needs: (.*)$/gm)]
      .filter(([, , needs]) => /\bdast\b/.test(needs))
      .map(([, name]) => name);
    assert.deepEqual(dependents, ['notify']);
  });

  test('only the version files and the alert depend on the Windows installer, which runs after the Release is public', () => {
    const installer = job('windows-installer');
    assert.match(installer, /^ {4}needs: publish$/m);
    assert.match(installer, /^ {4}if: needs\.publish\.result == 'success'$/m);
    const dependents = [...workflow.matchAll(/^ {2}([A-Za-z_-]+):\n(?: {4}.*\n)*? {4}needs: (.*)$/gm)]
      .filter(([, , needs]) => /\bwindows-installer\b/.test(needs))
      .map(([, name]) => name);
    assert.deepEqual(dependents, ['version-files', 'notify']);
    const notify = job('notify');
    const pairs = notify.match(/^ +pairs=\((.*)\)$/m)[1].split(' ');
    assert.ok(pairs.includes('"windows-installer:$WINDOWS_INSTALLER_RESULT"'));
    assert.match(notify, new RegExp(`^ +required=${pairs.length}$`, 'm'), 'a complete release counts every job');
  });
});

describe('version files of a release', () => {
  test('are written after the installer is attached, with read access only, and hold nothing', () => {
    const files = job('version-files');
    assert.match(files, /^ {4}needs: windows-installer$/m);
    assert.match(files, /^ {4}if: needs\.windows-installer\.result == 'success'$/m);
    assert.match(files, /^ {4}permissions:\n {6}contents: read\n {4}\w/m);
    assert.doesNotMatch(files, /secrets\.|environment:/);
    assert.match(files, /node apps\/web\/scripts\/fetch-installer-release\.mjs /);
    assert.doesNotMatch(workflow, /needs: .*version-files/);
  });
});

describe('update drill of the PC program', () => {
  const read = (name) => readFileSync(join(root, '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
  const jobOf = (text, name) => {
    const start = text.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `the ${name} job exists`);
    const next = text.slice(start + 1).search(/\n {2}[A-Za-z_-]+:\n/);
    return text.slice(start, next < 0 ? undefined : start + 1 + next);
  };
  const nightly = read('nightly.yml');
  const windows = read('agent-windows.yml');

  test('runs whole on Windows every night, on the commit of the run, and a failure reaches the alert', () => {
    const drill = jobOf(nightly, 'agent-update-drill');
    assert.match(drill, /^ {4}runs-on: windows-latest$/m);
    assert.match(drill, /ref: \$\{\{ needs\.plan\.outputs\.sha \}\}/);
    assert.match(drill, /upgrade-drill\.ps1 -BaseSha /);
    assert.match(jobOf(nightly, 'notify'), /needs: \[.*\bagent-update-drill\b.*\]/);
  });

  test('runs on a pull request only when a file of the update path changes', () => {
    const drill = jobOf(windows, 'agent-update-drill');
    assert.match(drill, /^ {4}needs: update-files$/m);
    assert.match(drill, /^ {4}if: needs\.update-files\.outputs\.changed == 'true'$/m);
    assert.match(drill, /upgrade-drill\.ps1 -BaseSha /);
    const pattern = new RegExp(jobOf(windows, 'update-files').match(/^ +UPDATE_FILES: '(.*)'$/m)[1]);
    for (const path of [
      'apps/agent/tools/run-agent.ps1', 'apps/agent/tools/launcher.ps1', 'apps/agent/tools/upgrade_drill.py',
      'apps/agent/tools/update-channel.json', 'apps/agent/src/uniover_agent/adapters/self_update.py',
      'apps/agent/src/uniover_agent/adapters/update_lock.py', 'apps/agent/src/uniover_agent/adapters/current_pointer.py',
      '.github/workflows/agent-windows.yml',
    ]) assert.match(path, pattern);
    for (const path of ['apps/agent/src/uniover_agent/main.py', 'apps/agent/README.md', 'apps/agent/tests/test_self_update.py']) {
      assert.doesNotMatch(path, pattern);
    }
  });
});
