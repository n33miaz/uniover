// Tests for the CI re-check conditions of deploy.yml, evaluated the way a partial re-run sees them: the outputs of the
// gate job come from the first attempt, the repository variables are read again.
// Also: the two ways of DEPLOY_IMAGE (the host builds, or it pulls an image built here), with the job graph evaluated the way
// GitHub does, the hook step run against a stand-in curl and the cleanup of old images against a stand-in gh.
// Usage: node --test .github/scripts/deploy-workflow.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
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
    assert.doesNotMatch(drill, /^ +ref:/m);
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

const jobNames = [...workflow.slice(workflow.indexOf('\njobs:\n')).matchAll(/^ {2}([A-Za-z_-]+):$/gm)].map(([, name]) => name);
const needsOf = (name) => (job(name).match(/^ {4}needs: \[?([^\]\n]*)\]?$/m)?.[1] ?? '').split(',').map((need) => need.trim()).filter(Boolean);

/** Evaluates a job or step condition: literals, context paths, operators and the functions these conditions use. */
function decide(expression, context, functions = {}) {
  const tokens = expression.replace(/^\$\{\{(.*)\}\}$/, '$1').match(/'[^']*'|[A-Za-z_][\w-]*(?:\.(?:\*|[\w-]+))*|\d+|[=!]=|&&|\|\||\S/g);
  const js = tokens.map((token, index) => {
    if (token.startsWith("'")) return JSON.stringify(token.slice(1, -1));
    if (/^[A-Za-z_]/.test(token)) return tokens[index + 1] === '(' ? `fn[${JSON.stringify(token)}]` : `lookup(${JSON.stringify(token)})`;
    assert.match(token, /^(\d+|[=!]=|&&|\|\||[!(),>])$/, `known token in ${expression}`);
    return token;
  });
  const lookup = (path) => path.split('.').reduce((value, key) => value?.[key], context) ?? '';
  const fn = { contains: (values, item) => values.includes(item), ...functions };
  return new Function('fn', 'lookup', `return (${js.join(' ')});`)(fn, lookup);
}

/**
 * The result of every job of a run. As on GitHub, a condition without a status function only holds when every ancestor
 * succeeded, not only the jobs in `needs`: one skipped ancestor skips the whole chain below it.
 */
function simulate({ gate, vars = {}, inputs = {}, fails = [], outputs = {} } = {}) {
  const results = {};
  const jobOutputs = { gate: { ref: 'develop', ...gate }, deploy: { deployed: 'true', alert_open: 'false' }, ...outputs };
  const ancestors = (name) => needsOf(name).flatMap((need) => [need, ...ancestors(need)]);
  const pending = [...jobNames];
  while (pending.length > 0) {
    const name = pending.splice(pending.findIndex((candidate) => needsOf(candidate).every((need) => need in results)), 1)[0];
    const needs = Object.fromEntries(needsOf(name).map((need) => [need, {
      result: results[need], outputs: results[need] === 'skipped' ? {} : jobOutputs[need] ?? {},
    }]));
    needs['*'] = { result: Object.values(needs).map((need) => need.result) };
    const when = job(name).match(/^ {4}if: (.*)$/m)?.[1] ?? 'success()';
    const succeeded = () => ancestors(name).every((need) => results[need] === 'success');
    const functions = { always: () => true, success: succeeded };
    const holds = decide(when, { needs, vars, inputs, github: { ref_name: 'develop', run_attempt: 1 } }, functions);
    const runs = holds && (/\b(always|success)\(\)/.test(when) || succeeded());
    results[name] = !runs ? 'skipped' : fails.includes(name) ? 'failure' : 'success';
  }
  return results;
}
const ran = (results) => jobNames.filter((name) => results[name] !== 'skipped' && name !== 'gate' && name !== 'notify').sort();

describe('job graph with and without an image of the registry', () => {
  const built = { image: 'registry', image_build: 'true' };
  const hostBuilds = { image: 'off', image_build: 'false' };
  const releaseChain = [
    'dast', 'deploy', 'launcher', 'launcher_build', 'migrate', 'publish', 'release', 'sign_agent_manifest',
    'version-files', 'web-assets', 'windows-installer',
  ];

  for (const [mode, image, extra] of [['off', hostBuilds, []], ['registry', built, ['image']]]) {
    const continuous = { publish: 'true', kind: 'continuous', ...image };
    const release = { publish: 'true', kind: 'release', ...image };

    test(`${mode}: a continuous push publishes and a release runs its whole chain`, () => {
      assert.deepEqual(ran(simulate({ gate: continuous })), ['dast', 'deploy', 'migrate', ...extra].sort());
      assert.deepEqual(ran(simulate({ gate: release })), [...releaseChain, ...extra].sort());
    });

    test(`${mode}: a failed or cancelled job stops everything after it`, () => {
      const after = (options) => ran(simulate({ gate: release, ...options }));
      assert.deepEqual(after({ fails: ['gate'] }), [], 'the gate can fail after it wrote publish=true (Nightly check)');
      assert.deepEqual(after({ fails: ['migrate'] }), ['migrate', ...extra].sort());
      assert.deepEqual(after({ fails: ['deploy'] }), ['deploy', 'migrate', ...extra].sort(), 'deployed=true was written before the health wait failed');
      assert.deepEqual(after({ fails: ['launcher_build'] }), ['dast', 'deploy', 'launcher_build', 'migrate', ...extra].sort());
      assert.deepEqual(after({ fails: ['sign_agent_manifest'] }),
        ['dast', 'deploy', 'launcher', 'launcher_build', 'migrate', 'release', 'sign_agent_manifest', ...extra].sort());
      assert.deepEqual(ran(simulate({ gate: continuous, outputs: { migrate: { superseded: 'true' } } })), ['migrate', ...extra].sort());
    });

    test(`${mode}: nothing runs for a push that does not publish`, () => {
      assert.deepEqual(ran(simulate({ gate: { publish: 'false', image: 'off', image_build: 'false' } })), []);
    });
  }

  test('a failed build stops migrate before the database, so nothing is deployed, and the alert says so', () => {
    const results = simulate({ gate: { publish: 'true', kind: 'continuous', ...built }, fails: ['image', 'migrate'] });
    assert.deepEqual(ran(results), ['image', 'migrate']);
    assert.equal(results.notify, 'success');
    const migrate = job('migrate');
    const { step } = stepAndPrevious(migrate, 'wait-for-image.sh');
    assert.equal(condition(step), "needs.gate.outputs.image == 'registry'");
    assert.doesNotMatch(step, /continue-on-error/);
    assert.ok(migrate.indexOf('bash .github/scripts/wait-for-image.sh') < migrate.indexOf('bash scripts/migrate-all.sh'));
    assert.ok(Number(migrate.match(/^ {4}timeout-minutes: (\d+)$/m)[1]) >= 35 + 50 + 20);
    assert.match(job('notify'), /^ {10}IMAGE_RESULT: \$\{\{ needs\.image\.result \}\}$/m);
    assert.match(job('notify'), /\[ "\$IMAGE_RESULT" = "failure" \] && failed="\$failed image"/);
  });

  test('no publishing job has the image job among its ancestors: skipped, it would skip them all', () => {
    assert.deepEqual(jobNames.filter((name) => needsOf(name).includes('image')), ['notify']);
  });

  test('a deploy that succeeds without the image job can close an alert opened by it', () => {
    assert.match(job('notify'), /\[ "\$IMAGE_RESULT" = skipped \] && IMAGE_RESULT=success/);
    assert.match(job('notify'), /alert_can_close .*"image:\$IMAGE_RESULT"/);
  });

  test('a manual run that only builds stops after the image, in its own queue, without an alert', () => {
    const inputs = { image_only: true };
    for (const fails of [[], ['image'], ['gate']]) {
      const results = simulate({ gate: { publish: 'false', image: 'off', image_build: 'true' }, inputs, fails });
      assert.deepEqual(ran(results), fails[0] === 'gate' ? [] : ['image']);
    }
    const notify = job('notify');
    assert.match(notify, /^ {10}IMAGE_ONLY: \$\{\{ inputs\.image_only && !inputs\.alert_drill && 'true' \|\| 'false' \}\}$/m);
    assert.ok(notify.indexOf('if [ "$IMAGE_ONLY" = true ]; then') < notify.indexOf('gh issue'), 'it leaves before any issue');
    assert.match(workflow, /^ {6}image_only:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false$/m);
    assert.match(workflow, /inputs\.image_only && !inputs\.alert_drill && 'deploy-image-only' \|\| inputs\.alert_drill && 'deploy-alert-drill' \|\| 'deploy-production'/);
    assert.match(stepAndPrevious(job('gate'), 'id: new').step, /^ {10}IMAGE_ONLY: \$\{\{ inputs\.image_only && 'true' \|\| 'false' \}\}$/m);
  });

  test('the alert drill still builds and publishes nothing', () => {
    const results = simulate({ inputs: { alert_drill: true, image_only: true }, fails: ['alert-drill'] });
    assert.deepEqual(ran(results), ['alert-drill']);
    assert.equal(results.notify, 'success');
    const plan = stepAndPrevious(job('gate'), 'deploy-image-plan.sh').step;
    assert.match(condition(plan), /!inputs\.alert_drill/);
  });
});

/** Runs a bash script with stand-in commands ({ name: bash body }) first in PATH; returns status, output and written files. */
function runBash(args, env, commands = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-image-'));
  try {
    for (const [name, body] of Object.entries(commands)) writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    for (const name of ['output', 'calls']) writeFileSync(join(dir, name), '');
    const result = spawnSync('bash', args, {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, ...env, FAKE: dir, GITHUB_OUTPUT: join(dir, 'output'), PATH: `${dir}${delimiter}${process.env.PATH}` },
    });
    const file = (name) => readFileSync(join(dir, name), 'utf8');
    return { status: result.status, log: result.stdout + result.stderr, output: file('output'), calls: file('calls') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const commit = 'a'.repeat(40);
const image = `ghcr.io/owner/repo@sha256:${'b'.repeat(64)}`;

describe('DEPLOY_IMAGE', () => {
  const plan = (value, publish = 'true', only = 'false') =>
    runBash(['.github/scripts/deploy-image-plan.sh'], { DEPLOY_IMAGE: value, PUBLISH: publish, IMAGE_ONLY: only });

  test('off is the default, registry builds, and any other value is off with a warning', () => {
    for (const [value, mode, build, warns] of [
      ['', 'off', 'false', false], ['off', 'off', 'false', false], ['registry', 'registry', 'true', false],
      ['Registry', 'off', 'false', true], ['on', 'off', 'false', true],
    ]) {
      const { status, output, log } = plan(value);
      assert.equal(status, 0);
      assert.equal(output, `image=${mode}\nimage_build=${build}\n`, `DEPLOY_IMAGE='${value}'`);
      assert.equal(/::warning::/.test(log), warns, `DEPLOY_IMAGE='${value}'`);
    }
  });

  test('a run that does not publish builds only when it was asked to', () => {
    assert.equal(plan('registry', '').output, 'image=registry\nimage_build=false\n');
    assert.equal(plan('registry', 'false').output, 'image=registry\nimage_build=false\n');
    assert.equal(plan('off', '', 'true').output, 'image=off\nimage_build=true\n');
  });

  test('the gate passes the variable and hands the decision to the other jobs', () => {
    const gate = job('gate');
    assert.match(gate, /^ {10}DEPLOY_IMAGE: \$\{\{ vars\.DEPLOY_IMAGE \|\| 'off' \}\}$/m);
    assert.match(gate, /^ {6}image: \$\{\{ steps\.image\.outputs\.image \}\}$/m);
    assert.match(gate, /^ {6}image_build: \$\{\{ steps\.image\.outputs\.image_build \}\}$/m);
  });
});

describe('deploy hook', () => {
  const step = stepAndPrevious(job('deploy'), 'id: hook').step;
  const script = step.slice(step.indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const hook = (env, code = 200) => runBash(['-eo', 'pipefail', '-c', script], {
    HOOK_URL: 'https://host.invalid/hook?key=k', GITHUB_SHA: commit, IMAGE_MODE: 'off', IMAGE: '', ...env,
  }, { curl: `printf '%s\\n' "\${@: -1}" >> "$FAKE/calls"\nprintf ${code}` });

  test('off sends the commit in ref, as before', () => {
    for (const mode of ['off', '']) {
      const { status, calls, output } = hook({ IMAGE_MODE: mode, IMAGE: image });
      assert.equal(status, 0);
      assert.equal(calls, `https://host.invalid/hook?key=k&ref=${commit}\n`);
      assert.equal(output, 'deployed=true\n');
    }
  });

  test('registry sends the image by digest, URL encoded, and no ref', () => {
    const { status, calls, output } = hook({ IMAGE_MODE: 'registry', IMAGE: image });
    assert.equal(status, 0);
    assert.equal(calls, `https://host.invalid/hook?key=k&imgURL=ghcr.io%2Fowner%2Frepo%40sha256%3A${'b'.repeat(64)}\n`);
    assert.equal(output, 'deployed=true\n');
  });

  test('registry without an image by digest calls nothing', () => {
    for (const value of ['', 'ghcr.io/owner/repo:latest', `${image}&ref=x`]) {
      const { status, calls, output } = hook({ IMAGE_MODE: 'registry', IMAGE: value });
      assert.notEqual(status, 0);
      assert.equal(calls + output, '');
    }
  });

  test('a refused hook fails in both ways', () => {
    for (const mode of ['off', 'registry']) {
      const { status, output } = hook({ IMAGE_MODE: mode, IMAGE: image }, 400);
      assert.equal(status, 1);
      assert.equal(output, '');
    }
  });

  test('only a 400 with registry tells to check the image of the panel, without the address of the hook', () => {
    const error = (mode, code) => hook({ IMAGE_MODE: mode, IMAGE: image }, code).log.split('\n').find((line) => line.startsWith('::error::'));
    assert.match(error('registry', 400), /a imagem definida no painel ainda existe no registro/);
    assert.doesNotMatch(error('registry', 400), /https?:|host\.invalid|key=|ghcr/);
    for (const [mode, code] of [['off', 400], ['registry', 401], ['registry', 500]]) {
      assert.doesNotMatch(error(mode, code), /ainda existe no registro/, `${mode} ${code}`);
    }
  });

  test('the mode and the image come from the jobs of this run', () => {
    assert.match(step, /^ {10}IMAGE_MODE: \$\{\{ needs\.gate\.outputs\.image \}\}$/m);
    assert.match(step, /^ {10}IMAGE: \$\{\{ needs\.migrate\.outputs\.image \}\}$/m);
    assert.match(job('migrate'), /^ {6}image: \$\{\{ steps\.image\.outputs\.image \}\}$/m);
  });
});

describe('wait for the image', () => {
  // states: what each poll answers for the image job; the last one repeats.
  const wait = (states, { artifact = image, timeout = '1' } = {}) => runBash(['.github/scripts/wait-for-image.sh'], {
    GITHUB_REPOSITORY: 'owner/repo', GITHUB_RUN_ID: '7', POLL_SECONDS: '0', TIMEOUT_MINUTES: timeout, STATES: states.join('\n'), ARTIFACT: artifact,
  }, {
    gh: `echo "$*" >> "$FAKE/calls"
if [ "$1" = run ]; then
  while [ "$1" != --dir ]; do shift; done
  printf '%s\\n' "$ARTIFACT" > "$2/image.txt"
  exit 0
fi
state=$(sed -n "$(wc -l < "$FAKE/calls")p" <<< "$STATES")
[ -n "$state" ] || state=$(tail -n1 <<< "$STATES")
case "$state" in
  error) exit 1 ;;
  missing) echo '{"jobs":[{"id":1,"name":"migrate","status":"in_progress","conclusion":null}]}' ;;
  queued | in_progress) echo '{"jobs":[{"id":2,"name":"image","status":"'"$state"'","conclusion":null}]}' ;;
  *) echo '{"jobs":[{"id":2,"name":"image","status":"completed","conclusion":"'"$state"'"}]}' ;;
esac`,
  });

  test('hands over the image once the job ends green, through missing, queued and unreadable answers', () => {
    const { status, output, calls } = wait(['missing', 'queued', 'error', 'in_progress', 'success']);
    assert.equal(status, 0);
    assert.equal(output, `image=${image}\n`);
    assert.match(calls, /run download 7 --name deploy-image /);
    assert.match(job('image'), /^ {10}name: deploy-image\n {10}path: image\.txt$/m);
  });

  test('fails when the build failed, was cancelled or skipped, never ended, or gave no digest', () => {
    for (const state of ['failure', 'cancelled', 'skipped', 'timed_out']) {
      const { status, output } = wait(['in_progress', state]);
      assert.equal(status, 1, state);
      assert.equal(output, '');
    }
    for (const state of ['in_progress', 'missing', 'error']) assert.equal(wait([state], { timeout: '0' }).status, 1, state);
    assert.equal(wait(['success'], { artifact: 'ghcr.io/owner/repo:latest' }).status, 1);
  });
});

describe('image job', () => {
  const text = job('image');
  const nightly = readFileSync(join(root, '.github/workflows/nightly.yml'), 'utf8').replace(/\r\n/g, '\n');

  test('is the only one that writes packages, and reads no secret nor environment', () => {
    assert.equal(workflow.match(/packages: write/g).length, 1);
    assert.match(text, /^ {4}permissions:\n {6}contents: read\n {6}packages: write.*\n {4}\w/m);
    assert.doesNotMatch(text, /secrets\.|environment:/);
  });

  test('uses the pinned actions the nightly image job has', () => {
    for (const action of ['docker/setup-buildx-action', 'docker/build-push-action']) {
      const pin = (source) => source.match(new RegExp(`uses: (${action}@[0-9a-f]{40} # v[\\d.]+)`))[1];
      assert.equal(pin(text), pin(nightly));
    }
  });

  test('pushes linux/amd64 under the commit, with the commit inside, as one manifest', () => {
    const build = stepAndPrevious(text, 'docker/build-push-action@').step;
    assert.match(build, /^ {10}push: true$/m);
    assert.match(build, /^ {10}platforms: linux\/amd64$/m);
    assert.match(build, /^ {10}tags: .*:\$\{\{ github\.sha \}\}$/m);
    assert.match(build, /^ {12}RENDER_GIT_COMMIT=\$\{\{ github\.sha \}\}$/m);
    assert.match(build, /^ {10}provenance: false$/m, 'an attestation would be one more, untagged, package version');
    assert.match(build, /^ {10}cache-from: type=gha$/m);
    assert.match(build, /^ {10}cache-to: type=gha,mode=max,ignore-error=true$/m);
  });

  test('the cleanup never fails the deploy and never runs for a build without a deploy', () => {
    const prune = stepAndPrevious(text, 'run: bash .github/scripts/prune-images.sh').step;
    assert.match(prune, /^ {8}continue-on-error: true$/m);
    assert.match(prune, /^ {8}timeout-minutes: \d$/m);
    assert.equal(condition(prune), '${{ !inputs.image_only }}');
    assert.match(prune, /^ {10}DEPLOY_IMAGE_PANEL: \$\{\{ vars\.DEPLOY_IMAGE_PANEL \}\}$/m);
  });
});

describe('cleanup of old images', () => {
  const sha = (n) => n.toString(16).padStart(40, '0');
  // Version n was created on day n and carries the tag of commit n.
  const version = (n, tags = [sha(n)]) => ({ id: n, created_at: new Date(Date.UTC(2026, 0, n)).toISOString(), metadata: { container: { tags } } });
  const prune = ({ versions, live = sha(1), keep = '3', current = sha(9), panel = sha(9), listStatus = 0, deleteStatus = 0, health } = {}) => {
    const pages = versions.length > 0 ? [versions] : [];
    const result = runBash(['.github/scripts/prune-images.sh'], {
      DEPLOY_IMAGE_KEEP: keep, DEPLOY_IMAGE_PANEL: panel, GITHUB_SHA: current, GITHUB_REPOSITORY: 'Owner/Repo', OWNER_TYPE: 'User', APP_URL: 'https://app.invalid',
      LIST: JSON.stringify(pages[0] ?? []), LIST_STATUS: String(listStatus), DELETE_STATUS: String(deleteStatus),
      HEALTH: health ?? JSON.stringify({ commit: live }),
    }, {
      curl: 'printf "%s" "$HEALTH"',
      gh: `case "$*" in
  *DELETE*) printf '%s\\n' "\${@: -1}" >> "$FAKE/calls"; exit "$DELETE_STATUS" ;;
  *page=1) printf '%s' "$LIST"; exit "$LIST_STATUS" ;;
  *) echo '[]' ;;
esac`,
    });
    return { ...result, deleted: result.calls.split('\n').filter(Boolean).map((path) => Number(path.split('/').at(-1))) };
  };
  const nine = Array.from({ length: 9 }, (_, index) => version(index + 1));

  test('keeps the newest N, the one in the air and the one just pushed', () => {
    const { status, deleted, calls } = prune({ versions: nine, live: sha(2) });
    assert.equal(status, 0);
    assert.deepEqual(deleted.sort(), [1, 3, 4, 5, 6]);
    assert.match(calls, /^\/users\/Owner\/packages\/container\/repo\/versions\/\d+$/m);
    assert.deepEqual(prune({ versions: nine, live: sha(9), current: sha(1) }).deleted.sort(), [2, 3, 4, 5, 6], 'an old commit deployed again');
  });

  test('keeps the image of the panel when it is the oldest one', () => {
    const { status, deleted } = prune({ versions: nine, live: sha(9), panel: sha(1) });
    assert.equal(status, 0);
    assert.deepEqual(deleted.sort(), [2, 3, 4, 5, 6]);
  });

  test('deletes nothing when the image of the panel is empty, not valid or not in the registry', () => {
    for (const panel of ['', 'latest', sha(1).slice(0, 12), `${sha(1)}0`, 'A'.repeat(40), `ghcr.io/owner/repo:${sha(1)}`, sha(99)]) {
      const { status, deleted, log } = prune({ versions: nine, live: sha(9), panel });
      assert.equal(status, 0, `panel '${panel}'`);
      assert.deepEqual(deleted, [], `panel '${panel}'`);
      assert.match(log, /::warning::.*DEPLOY_IMAGE_PANEL.*: no old image was deleted\./, `panel '${panel}'`);
    }
  });

  test('deletes nothing when the commit in the air or the list is unknown', () => {
    for (const options of [{ health: '' }, { health: '{"commit":null}' }, { health: 'oops' }, { listStatus: 1 }]) {
      const { status, deleted, log } = prune({ versions: nine, ...options });
      assert.equal(status, 0);
      assert.deepEqual(deleted, []);
      assert.match(log, /::warning::/);
    }
  });

  test('leaves alone a version without a tag or with a tag that is not a commit', () => {
    const versions = [version(1, []), version(2, ['stable']), version(3, [sha(3), 'stable']), ...nine.slice(3)];
    assert.deepEqual(prune({ versions, live: sha(9) }).deleted.sort(), [4, 5, 6]);
  });

  test('an invalid DEPLOY_IMAGE_KEEP warns and keeps 20', () => {
    const versions = Array.from({ length: 25 }, (_, index) => version(index + 1));
    for (const keep of ['0', '1', '-3', 'all', '1000']) {
      const { deleted, log } = prune({ versions, keep, live: sha(25), current: sha(25), panel: sha(25) });
      assert.deepEqual(deleted.sort((a, b) => a - b), [1, 2, 3, 4, 5], `keep '${keep}'`);
      assert.match(log, /::warning::/);
    }
  });

  test('a refused delete only warns', () => {
    const { status, log } = prune({ versions: nine, live: sha(9), deleteStatus: 1 });
    assert.equal(status, 0);
    assert.match(log, /::warning::/);
  });
});

describe('what enters the image', () => {
  const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n');
  const ignore = readFileSync(join(root, '.dockerignore'), 'utf8').split(/\r?\n/);

  test('the last stage carries the commit, after its files so they stay in the cache', () => {
    const last = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    const at = ['COPY --from=downloads', 'ARG RENDER_GIT_COMMIT\nENV RENDER_GIT_COMMIT=$RENDER_GIT_COMMIT\n', 'ENTRYPOINT'].map((text) => last.indexOf(text));
    assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2]);
  });

  test('the commit is the only build argument the workflow gives, and no stage mounts a secret', () => {
    const args = job('image').match(/^ {10}build-args: \|\n((?: {12}.*\n)+)/m)[1].trim().split('\n');
    assert.equal(args.length, 1);
    assert.doesNotMatch(dockerfile, /--mount=type=secret/);
  });

  test('credential and key files stay out of the build context', () => {
    for (const pattern of ['.git', '**/.env', '**/.env.*', '**/.secrets', '**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx', '**/*.jks', '**/*.keystore']) {
      assert.ok(ignore.includes(pattern), pattern);
    }
  });
});
