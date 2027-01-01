// Tests for what holds or frees the GitHub Actions runners: the concurrency groups, the jobs a closed pull request must
// not start, and when the deploy needs its notify job. The expressions are read from the workflows and evaluated.
// Usage: node --test .github/scripts/workflow-queue.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => readFileSync(join(root, '.github', file), 'utf8').replace(/\r\n/g, '\n');

/** Evaluates a GitHub expression: literals, context paths, ==, !=, >, !, &&, ||, parentheses and the functions below. */
function evaluate(expression, context) {
  const lookup = (path) => path.split('.').reduce((value, key) => value?.[key], context) ?? '';
  const tokens = expression.match(/'[^']*'|[A-Za-z_][\w-]*(?:\.(?:\*|[\w-]+))*|\d+|[=!]=|&&|\|\||\S/g);
  const js = tokens.map((token, index) => {
    if (token.startsWith("'")) return JSON.stringify(token.slice(1, -1));
    if (/^[A-Za-z_]/.test(token)) return tokens[index + 1] === '(' ? `fn.${token}` : `lookup(${JSON.stringify(token)})`;
    assert.match(token, /^(\d+|[=!]=|&&|\|\||[!(),>])$/, `known token in ${expression}`);
    return token;
  });
  const fn = {
    always: () => true,
    contains: (list, item) => list.includes(item),
    startsWith: (text, prefix) => String(text).toLowerCase().startsWith(prefix.toLowerCase()),
    format: (text, value) => text.replace('{0}', value),
  };
  return new Function('fn', 'lookup', `return (${js.join(' ')});`)(fn, lookup);
}

/** The text with every expression between ${{ and }} replaced by its value. */
const render = (text, context) => text.replace(/\$\{\{(.*?)\}\}/gs, (_, expression) => String(evaluate(expression, context)));

function concurrency(file) {
  const block = read(`workflows/${file}`).match(/\nconcurrency:\n((?: {2,}.*\n)+)/)?.[1];
  assert.ok(block, `${file} has a concurrency block`);
  // `: ` inside a plain scalar is a YAML syntax error that stops the whole workflow: such a value needs a block scalar.
  for (const [, key, value] of block.matchAll(/^ {2}([\w-]+): (.*)$/gm)) assert.doesNotMatch(value, /: /, `${file}: ${key} is valid YAML`);
  const at = block.indexOf('  cancel-in-progress: ');
  const group = block.slice(block.indexOf('  group: ') + 9, at).replace(/^>-\n/, '').replace(/^ *#.*\n/gm, '').trim();
  const cancel = block.slice(at).match(/^ {2}cancel-in-progress: (.*)$/m)[1];
  const of = (github, extra = {}) => {
    const context = { github, vars: {}, inputs: {}, ...extra };
    return { group: render(group, context), cancels: render(cancel, context) === 'true' };
  };
  return { block, of };
}

let runId = 100;
const run = (event_name, ref, event = {}) => ({ event_name, ref, run_id: String(++runId), sha: `sha${runId}`, event });
const push = (branch, message = 'fix(web): something') => run('push', `refs/heads/${branch}`, { head_commit: { message } });
const pull = (number, action = 'synchronize') => run('pull_request', `refs/pull/${number}/merge`, { action, pull_request: { number } });

/** Whether a newer run cancels an older one that is still in progress. */
const replaces = (queue, newer, older) => queue.of(newer).cancels && queue.of(newer).group === queue.of(older).group;
/** Whether two runs share a group: even without cancel-in-progress, a group drops its older pending run. */
const shares = (queue, one, other) => queue.of(one).group === queue.of(other).group;

describe('concurrency groups', () => {
  // One run in progress and at most one waiting: the shared group drops the older waiting run.
  for (const file of ['ci.yml', 'codeql.yml', 'scorecard.yml', 'agent-windows.yml']) {
    test(`${file}: a newer develop push replaces the waiting run and never cancels the one in progress`, () => {
      const queue = concurrency(file);
      assert.ok(shares(queue, push('develop'), push('develop')));
      assert.ok(!queue.of(push('develop')).cancels);
    });

    test(`${file}: a release push shares its group with nothing`, () => {
      const queue = concurrency(file);
      const release = () => push('develop', 'chore: release 1.2.3');
      assert.ok(!queue.of(release()).cancels);
      assert.ok(!shares(queue, push('develop'), release()));
      assert.ok(!shares(queue, release(), release()));
    });
  }

  test('no workflow can cancel a push run by config', () => {
    for (const file of readdirSync(join(root, '.github', 'workflows')).filter((name) => name.endsWith('.yml'))) {
      if (!/\nconcurrency:\n/.test(read(`workflows/${file}`))) continue;
      for (const branch of ['develop', 'main', 'homolog']) assert.ok(!concurrency(file).of(push(branch)).cancels, `${file} cancels a ${branch} push`);
    }
  });

  for (const file of ['codeql.yml', 'ci.yml', 'nightly.yml', 'agent-windows.yml']) {
    test(`${file}: a newer commit cancels the run of its own pull request only`, () => {
      const queue = concurrency(file);
      assert.ok(replaces(queue, pull(7), pull(7)));
      assert.ok(!shares(queue, pull(7), pull(8)));
      assert.ok(!shares(queue, pull(7), push('develop')));
    });
  }

  for (const file of ['codeql.yml', 'scorecard.yml']) {
    test(`${file}: a scheduled run shares its group with nothing`, () => {
      const queue = concurrency(file);
      const schedule = () => run('schedule', 'refs/heads/develop');
      assert.ok(!queue.of(schedule()).cancels);
      assert.ok(!shares(queue, schedule(), schedule()));
      assert.ok(!shares(queue, schedule(), push('develop')));
    });
  }

  test('codeql.yml: pushes to main share their group with nothing', () => {
    assert.ok(!shares(concurrency('codeql.yml'), push('main'), push('main')));
  });

  test('agent-windows.yml: pushes to main and manual runs share their group with nothing', () => {
    const queue = concurrency('agent-windows.yml');
    const manual = () => run('workflow_dispatch', 'refs/heads/develop');
    assert.ok(!shares(queue, push('main'), push('main')));
    assert.ok(!queue.of(manual()).cancels);
    assert.ok(!shares(queue, manual(), manual()));
    assert.ok(!shares(queue, manual(), push('develop')));
  });

  test('scorecard.yml: the branch protection event shares its group with nothing', () => {
    const event = () => run('branch_protection_rule', 'refs/heads/develop');
    assert.ok(!shares(concurrency('scorecard.yml'), event(), event()));
    assert.ok(!shares(concurrency('scorecard.yml'), event(), push('develop')));
  });

  test('ci.yml: pushes to main and homolog are never cancelled nor replaced', () => {
    for (const branch of ['main', 'homolog']) {
      assert.ok(!concurrency('ci.yml').of(push(branch)).cancels);
      assert.ok(!shares(concurrency('ci.yml'), push(branch), push(branch)));
    }
  });

  test('deploy.yml: the production queue keeps every pending run and cancels none', () => {
    const queue = concurrency('deploy.yml');
    assert.match(queue.block, /^ {2}cancel-in-progress: false$/m);
    assert.match(queue.block, /^ {2}queue: max$/m);
    const continuous = { vars: { DEPLOY_MODE: 'continuous' } };
    assert.equal(queue.of(push('develop'), continuous).group, 'deploy-production');
    assert.equal(queue.of(push('develop', 'chore: release 1.2.3')).group, 'deploy-production');
    assert.match(queue.of(push('develop')).group, /^deploy-skip-\d+$/);
    assert.equal(queue.of(run('workflow_dispatch', 'refs/heads/develop'), { inputs: { alert_drill: true } }).group, 'deploy-alert-drill');
    assert.equal(queue.of(run('workflow_dispatch', 'refs/heads/develop'), { inputs: { image_only: true } }).group, 'deploy-image-only');
    assert.equal(queue.of(run('workflow_dispatch', 'refs/heads/develop')).group, 'deploy-production');
  });
});

describe('closed pull requests', () => {
  for (const file of ['ci.yml', 'nightly.yml']) {
    const text = read(`workflows/${file}`);

    test(`${file}: closing enters the group of the pull request and cancels its run`, () => {
      assert.match(text, /^ {4}types: \[opened, synchronize, reopened, closed\]$/m);
      assert.ok(replaces(concurrency(file), pull(7, 'closed'), pull(7)));
    });

    test(`${file}: no job starts for a closed pull request, so it takes no runner`, () => {
      const jobs = text.slice(text.indexOf('\njobs:\n') + 6).split(/\n(?= {2}[\w-]+:\n)/).slice(1);
      assert.ok(jobs.length > 5);
      for (const body of jobs) {
        const name = body.match(/^ {2}([\w-]+):/)[1];
        const when = body.match(/^ {4}if: (.*)$/m)?.[1].replace(/^\$\{\{|\}\}$/g, '') ?? '';
        // A job with needs and no always() is skipped along with them; the others decide by themselves.
        if (/^ {4}needs:/m.test(body) && !when.includes('always()')) continue;
        assert.ok(when, `${name} has a condition`);
        const context = { github: { ...pull(7, 'closed'), base_ref: 'develop', head_ref: 'fix/x' }, vars: { TERMS_CHECK: 'on' } };
        context.github.event.pull_request.user = { type: 'User' };
        assert.ok(!evaluate(when, context), `${name} does not run on closed`);
        if (name === 'notify') continue; // the nightly alert never runs on a pull request
        context.github.event.action = 'synchronize';
        assert.ok(evaluate(when, context), `${name} still runs on a new commit`);
      }
    });
  }
});

describe('ci.yml: the generated contracts', () => {
  const text = read('workflows/ci.yml');
  const jobs = Object.fromEntries(text.slice(text.indexOf('\njobs:\n') + 6).split(/\n(?= {2}[\w-]+:\n)/).slice(1)
    .map((body) => [body.match(/^ {2}([\w-]+):/)[1], body]));
  const job = jobs['contracts-sync'] ?? '';

  /** Whether the paths of the contracts_sync filter select a file; they are folders ending in /** or whole files. */
  const selects = (file) => {
    const paths = [...(text.match(/^ {12}contracts_sync:\n((?: {14}- .*\n)+)/m)?.[1] ?? '').matchAll(/- '(.*)'/g)].map((match) => match[1]);
    return paths.some((path) => (path.endsWith('/**') ? file.startsWith(path.slice(0, -2)) : file === path));
  };

  test('contracts-sync generates everything again and compares it', () => {
    assert.match(job, /^ {8}run: npm --prefix contracts run check$/m);
    assert.doesNotMatch(job, /continue-on-error/);
  });

  test('contracts-sync takes a runner only when one of its paths changed', () => {
    assert.match(text, /^ {6}contracts_sync: \$\{\{ steps\.filter\.outputs\.contracts_sync \}\}$/m);
    const when = job.match(/^ {4}if: (.*)$/m)?.[1] ?? 'missing';
    const runs = (contracts_sync) => evaluate(when, { needs: { changes: { outputs: { contracts_sync } } } });
    assert.equal(runs('true'), true);
    assert.equal(runs('false'), false);
    for (const file of [
      'contracts/agent/envelope.schema.json', 'contracts/http/openapi.json', 'apps/api/src/UniOver.Host/Program.cs',
      'apps/web/src/app/core/api/generated/schema.ts', 'apps/agent/src/uniover_agent/contracts/registry.py', '.github/workflows/ci.yml',
    ]) assert.ok(selects(file), file);
    for (const file of ['apps/web/src/app/features/home/home.page.ts', 'apps/agent/src/uniover_agent/main.py', 'docs/deploy.md']) {
      assert.ok(!selects(file), file);
    }
  });

  test('ci-ok waits for every other job', () => {
    const needs = jobs['ci-ok'].match(/^ {4}needs: \[(.*)\]$/m)[1].split(', ');
    assert.deepEqual(needs.sort(), Object.keys(jobs).filter((name) => name !== 'ci-ok').sort());
    assert.ok(needs.includes('contracts-sync'));
  });

  test('ci-ok is red when a job failed and green when it passed or was skipped', () => {
    const script = jobs['ci-ok'].match(/- name: Resumir\n(?:.*\n)*? {8}run: \|\n((?: {10}.*\n)+)/)[1].replace(/^ {10}/gm, '');
    const status = (result) => spawnSync(process.env.WORKFLOW_TEST_BASH || 'bash', ['-e', '-c', script], {
      encoding: 'utf8', env: { ...process.env, RESULTS: `success ${result} success` },
    }).status;
    assert.deepEqual(['success', 'skipped', 'failure', 'cancelled'].map(status), [0, 0, 1, 1]);
  });
});

test('nightly.yml: both matrices are limited by the validated NIGHTLY_MAX_PARALLEL', () => {
  const text = read('workflows/nightly.yml');
  assert.match(text, /MAX_PARALLEL: \$\{\{ vars\.NIGHTLY_MAX_PARALLEL \|\| '3' \}\}/);
  const limits = text.match(/^ {6}max-parallel: \$\{\{ fromJSON\(needs\.plan\.outputs\.max_parallel\) \}\}$/gm);
  assert.equal(limits?.length, text.match(/^ {6}matrix:/gm).length);
});

test('ci.yml: both job selectors compare a push with the last tested one', () => {
  const text = read('workflows/ci.yml');
  assert.match(text, /id: push_base\n {8}if: github\.event_name == 'push'\n(?:.*\n){1,4} {8}run: bash \.github\/scripts\/ci-push-base\.sh/);
  assert.match(text, /^ {10}base: \$\{\{ steps\.push_base\.outputs\.base \}\}$/m);
  assert.match(text, /^ {10}BEFORE_SHA: \$\{\{ steps\.push_base\.outputs\.base \}\}$/m);
});

const deploy = read('workflows/deploy.yml');

describe('deploy notify job', () => {
  const notify = deploy.slice(deploy.indexOf('\n  notify:\n'));
  const when = notify.match(/^ {4}if: \$\{\{ (.*) \}\}$/m)[1];
  const runs = ({ results = ['success'], gate = 'success', ref = 'develop', alert_open = 'false', attempt = 1, drill = '' } = {}) =>
    Boolean(evaluate(when, {
      github: { ref_name: 'develop', run_attempt: attempt },
      inputs: { alert_drill: drill },
      needs: { '*': { result: results }, gate: { result: gate, outputs: { ref } }, deploy: { outputs: { alert_open } } },
    }));

  test('a good continuous deploy with no open alert does not wait for one more runner', () => {
    assert.equal(runs(), false);
  });

  test('any failure, an open or unread alert, a re-run and the drill still notify', () => {
    assert.ok(runs({ results: ['success', 'failure'] }), 'a failed job (the scan runs after the alert was read)');
    assert.ok(runs({ gate: 'failure', ref: '' }), 'a failed gate');
    assert.ok(runs({ alert_open: 'true' }), 'an open alert must be closed');
    assert.ok(runs({ alert_open: '' }), 'a release, a deploy that stopped early or an alert that could not be read');
    assert.ok(runs({ attempt: 2 }), 'a re-run may carry the alert state of its first attempt');
    assert.ok(runs({ drill: true }), 'the alert drill');
  });

  test('a push that stopped at the gate, or outside the production branch, stays silent', () => {
    assert.equal(runs({ ref: '', alert_open: '' }), false);
    assert.equal(runs({ ref: 'main', alert_open: '' }), false);
  });

  test('only notify can write issues', () => {
    assert.equal(deploy.match(/issues: write/g).length, 1);
    assert.match(notify, /issues: write/);
  });

  test('the stage that failed inside gate is the one the alert names', () => {
    const stage = deploy.match(/^ {6}failed_stage: \$\{\{ (.*) \}\}$/m)[1];
    const named = (gate, ref) => evaluate(stage, { steps: { gate: { outcome: gate }, ref: { outcome: ref } } });
    assert.equal(named('failure', 'skipped'), 'gate');
    assert.equal(named('skipped', 'skipped'), 'gate');
    assert.equal(named('success', 'failure'), 'channel');
    assert.equal(named('success', 'success'), 'version');
    assert.match(notify, /failed="\$failed \$\{FAILED_STAGE:-gate\}"/);
    assert.match(notify, /VERSION_RESULT: \$\{\{ needs\.gate\.outputs\.version_result \}\}/);
    assert.match(notify, /CHANNEL_RESULT: \$\{\{ needs\.gate\.outputs\.channel_result \}\}/);
  });
});

describe('superseded deploys', () => {
  test('only a continuous deploy accepts a CI run cancelled by a newer commit', () => {
    const modes = [...deploy.matchAll(/^ {10}ON_SUPERSEDED: \$\{\{ (.*) \}\}$/gm)].map((match) => match[1]);
    const of = (kind) => modes.map((mode) => evaluate(mode, { needs: { gate: { outputs: { kind } } } }));
    assert.deepEqual(of('continuous'), ['stop', 'go'], 'migrate stops, deploy (already released by migrate) goes on');
    assert.deepEqual(of('release'), ['fail', 'fail']);
  });

  test('a migrate that stopped touches no database, starts no deploy and is no migration baseline', () => {
    const step = read('scripts/migrations-changed.sh').match(/stop_step="\$\{STOP_STEP:-(.*)\}"/)[1];
    assert.ok(deploy.includes(`- name: ${step}\n        if: steps.wait.outputs.superseded == 'true'\n`));
    for (const name of ['Aplicar as migrations', 'Limpar a auditoria vencida']) {
      assert.match(deploy, new RegExp(`- name: ${name}.*\\n {8}if: .*steps\\.wait\\.outputs\\.superseded != 'true'\\n`));
    }
    assert.match(deploy, /^ {4}needs: \[migrate, gate\]\n {4}if: needs\.migrate\.outputs\.superseded != 'true'$/m);
  });

  test('the gate reads DEPLOY_SKIP_SUPERSEDED, on by default', () => {
    assert.match(deploy, /^ {10}SKIP_SUPERSEDED: \$\{\{ vars\.DEPLOY_SKIP_SUPERSEDED \|\| 'on' \}\}$/m);
  });
});

describe('grouped publications', () => {
  const gate = deploy.slice(deploy.indexOf('\n  gate:\n'), deploy.indexOf('\n  migrate:\n'));

  test('the gate reads DEPLOY_GROUP_MINUTES, off by default', () => {
    assert.match(gate, /^ {10}DEPLOY_GROUP_MINUTES: \$\{\{ vars\.DEPLOY_GROUP_MINUTES \|\| '0' \}\}$/m);
  });

  test('the gate reads DEPLOY_MAX_STALE_MINUTES, 20 by default', () => {
    assert.match(gate, /^ {10}DEPLOY_MAX_STALE_MINUTES: \$\{\{ vars\.DEPLOY_MAX_STALE_MINUTES \|\| '20' \}\}$/m);
  });

  test('the gate job outlives the longest wait, which a run never adds to the wait for the Nightly', () => {
    const longest = Number(read('scripts/release-gate.sh').match(/-gt (\d+) \]; then\n +echo "::warning::DEPLOY_GROUP_MINUTES /)[1]);
    assert.ok(Number(gate.match(/^ {4}timeout-minutes: (\d+)$/m)[1]) >= longest + 10);
    assert.match(gate, /id: nightly\n {8}if: .*steps\.new\.outputs\.kind == 'release'\n/);
  });

  test('the job whose success dates a publication is the one named deploy', () => {
    assert.match(read('scripts/release-gate.sh'), /select\(\.name == "deploy" and \.conclusion == "success"\)/);
    assert.match(deploy, /^ {2}deploy:\n {4}name: deploy$/m);
  });
});

/** The `run: |` block of the nightly step whose name starts with `prefix`, dedented as the runner sees it. */
function nightlyRun(prefix) {
  const lines = read('workflows/nightly.yml').split('\n');
  const start = lines.findIndex((line) => line.startsWith(`      - name: ${prefix}`));
  assert.ok(start >= 0, `step ${prefix}`);
  const run = lines.findIndex((line, index) => index > start && line === '        run: |');
  assert.ok(run > start && !lines.slice(start + 1, run).some((line) => line.startsWith('      - ')), `run block of ${prefix}`);
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && !line.startsWith(' '.repeat(10))) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

// A stand-in for `npx playwright test`: pass n writes the fixture report n (to PLAYWRIGHT_JSON_OUTPUT_NAME), the
// .last-run.json n and a trace, after moving the previous outputDir away as Playwright empties it, and exits with code n.
const fakeNpx = `#!/usr/bin/env bash
n=$(( $(cat "$FAKE_PW/count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_PW/count"
echo "$*" >> "$FAKE_PW/calls"
[ -d test-results ] && mv test-results "$FAKE_PW/output-before-$n"
mkdir -p test-results
echo "trace of pass $n" > "test-results/trace-$n.zip"
[ -f "$FAKE_PW/$n.report" ] && cp "$FAKE_PW/$n.report" "$PLAYWRIGHT_JSON_OUTPUT_NAME"
[ -f "$FAKE_PW/$n.lastrun" ] && cp "$FAKE_PW/$n.lastrun" test-results/.last-run.json
exit "$(cat "$FAKE_PW/$n.exit")"
`;

/**
 * A Playwright JSON report: one spec per test ({ id, status, expectedStatus?, results? }) in one file, plus the errors
 * outside tests.
 */
function report(tests, errors = []) {
  const count = (status) => tests.filter((t) => t.status === status).length;
  return JSON.stringify({
    config: {},
    suites: [{
      title: 'a.spec.ts', file: 'a.spec.ts', specs: tests.map((t) => ({
        id: t.id, title: `test ${t.id}`, file: 'a.spec.ts', ok: t.status !== 'unexpected',
        tests: [{
          projectName: 'iphone-12', status: t.status,
          expectedStatus: t.expectedStatus ?? (t.status === 'skipped' ? 'skipped' : 'passed'),
          results: t.results ?? [{ status: { expected: 'passed', skipped: 'skipped' }[t.status] ?? 'failed' }],
        }],
      })),
    }],
    errors,
    stats: { expected: count('expected'), unexpected: count('unexpected'), flaky: count('flaky'), skipped: count('skipped') },
  });
}
const lastRun = (failed) => JSON.stringify({ status: failed.length ? 'failed' : 'passed', failedTests: failed });

/** Runs the nightly E2E step with one { exit, report, lastrun } per Playwright pass; returns the exit code and traces. */
function runE2eStep(passes) {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-e2e-'));
  const [fake, bin, temp, web] = ['fake', 'bin', 'temp', 'web'].map((name) => join(dir, name));
  for (const folder of [fake, bin, temp, web]) mkdirSync(folder);
  writeFileSync(join(bin, 'npx'), fakeNpx, { mode: 0o755 });
  passes.forEach((pass, index) => {
    writeFileSync(join(fake, `${index + 1}.exit`), String(pass.exit));
    if (pass.report !== undefined) writeFileSync(join(fake, `${index + 1}.report`), pass.report);
    if (pass.lastrun !== undefined) writeFileSync(join(fake, `${index + 1}.lastrun`), pass.lastrun);
  });
  writeFileSync(join(dir, 'step.sh'), nightlyRun('E2E ('));
  const output = join(dir, 'github-output');
  writeFileSync(output, '');
  const bash = process.env.WORKFLOW_TEST_BASH || 'bash';
  const result = spawnSync(bash, ['-e', '-c', `PATH="$FAKE_BIN:$PATH"; . "$STEP"`], {
    cwd: web,
    encoding: 'utf8',
    env: {
      ...process.env, FAKE_PW: fake, FAKE_BIN: bin, STEP: join(dir, 'step.sh'), RUNNER_TEMP: temp, GITHUB_OUTPUT: output,
      PROJECT: 'iphone-12', SHARD: '2/5', CI: 'true',
    },
  });
  assert.equal(result.error, undefined, `bash runs (${bash})`);
  const calls = existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n') : [];
  const outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map((line) => line.split('=')));
  return { status: result.status, calls, outputs, temp, web, log: result.stdout + result.stderr };
}

describe('nightly e2e rerun of failed tests', () => {
  const ok = (id) => ({ id, status: 'expected' });
  const bad = (id) => ({ id, status: 'unexpected' });
  const firstFail = { exit: 1, report: report([ok('a'), bad('b')]), lastrun: lastRun(['b']) };

  test('a green first pass runs once', () => {
    const run = runE2eStep([{ exit: 0, report: report([ok('a'), ok('b')]), lastrun: lastRun([]) }]);
    assert.equal(run.status, 0, run.log);
    assert.deepEqual(run.calls, ['playwright test --project iphone-12 --shard 2/5']);
  });

  test('a test that passes on the rerun turns the shard green and keeps the first pass for diagnosis', () => {
    const run = runE2eStep([firstFail, { exit: 0, report: report([ok('b')]), lastrun: lastRun([]) }]);
    assert.equal(run.status, 0, run.log);
    assert.deepEqual(run.calls, ['playwright test --project iphone-12 --shard 2/5', 'playwright test --project iphone-12 --last-failed']);
    assert.equal(run.outputs.first_status, '1');
    assert.equal(run.outputs.rerun, 'true');
    const kept = join(run.temp, 'e2e-first-pass');
    assert.ok(existsSync(join(kept, 'test-results', 'trace-1.zip')), 'first pass trace kept after the rerun emptied test-results');
    assert.ok(existsSync(join(kept, 'test-results', '.last-run.json')), 'first pass failed list kept');
    assert.equal(readFileSync(join(kept, 'e2e-first.json'), 'utf8'), firstFail.report, 'first pass report kept');
  });

  test('a test that fails again fails the shard', () => {
    const run = runE2eStep([firstFail, { exit: 1, report: report([bad('b')]), lastrun: lastRun(['b']) }]);
    assert.notEqual(run.status, 0);
    assert.equal(run.calls.length, 2);
  });

  // One failure in a serial file: Playwright leaves the following tests unrun and lists them in .last-run.json too.
  const unrun = (id) => ({ id, status: 'skipped', expectedStatus: 'passed' });
  const skippedOnPurpose = { id: 'd', status: 'skipped' };
  const serialReport = report([ok('a'), bad('b'), unrun('c'), skippedOnPurpose]);
  const serialFail = { exit: 1, report: serialReport, lastrun: lastRun(['b', 'c']) };
  const bothPass = { exit: 0, report: report([ok('b'), ok('c')]), lastrun: lastRun([]) };

  test('a serial failure reruns, and passes when the failed and the unrun tests pass', () => {
    const run = runE2eStep([serialFail, bothPass]);
    assert.equal(run.status, 0, run.log);
    assert.equal(run.calls.length, 2);
  });

  test('a serial failure with a test that never got a result reruns too', () => {
    const first = report([bad('b'), { id: 'c', status: 'skipped', results: [] }]);
    const run = runE2eStep([{ ...serialFail, report: first }, bothPass]);
    assert.equal(run.status, 0, run.log);
    assert.equal(run.calls.length, 2);
  });

  for (const [name, listed] of Object.entries({
    'an unknown id': ['b', 'c', 'z'],
    'a test skipped on purpose': ['b', 'c', 'd'],
    'no unrun test': ['b'],
  })) {
    test(`no rerun after a serial failure whose list has ${name}`, () => {
      const run = runE2eStep([{ ...serialFail, lastrun: lastRun(listed) }, bothPass]);
      assert.equal(run.status, 1, run.log);
      assert.equal(run.calls.length, 1, 'the first pass only');
    });
  }

  for (const [name, tests] of Object.entries({
    'left the unrun test out': [ok('b')],
    'did not run the unrun test again': [ok('b'), unrun('c')],
    'skipped the unrun test': [ok('b'), { id: 'c', status: 'skipped' }],
  })) {
    test(`a serial rerun that ${name} keeps the first failure`, () => {
      const run = runE2eStep([serialFail, { exit: 0, report: report(tests), lastrun: lastRun([]) }]);
      assert.equal(run.status, 1, run.log);
      assert.equal(run.calls.length, 2);
      assert.match(run.log, /rerun did not pass 1 of 2 failed or unrun /);
    });
  }

  // Each case would pass on a rerun; none may turn the shard green.
  const noRerun = {
    'a global teardown error next to a failed test': { exit: 1, report: report([ok('a'), bad('b')], [{ message: 'Error: globalTeardown failed' }]), lastrun: lastRun(['b']) },
    'a global setup or web server error': { exit: 1, report: report([], [{ message: 'Error: Process from config.webServer was not able to start.' }]), lastrun: lastRun([]) },
    'a missing first report': { exit: 1, lastrun: lastRun(['b']) },
    'a malformed first report': { exit: 1, report: '{"suites": [', lastrun: lastRun(['b']) },
    'a first report without an errors list': { exit: 1, report: JSON.stringify({ ...JSON.parse(report([bad('b')])), errors: undefined }), lastrun: lastRun(['b']) },
    'a missing failed-test list': { exit: 1, report: report([ok('a'), bad('b')]) },
    'a malformed failed-test list': { exit: 1, report: report([ok('a'), bad('b')]), lastrun: 'not json' },
    'a failed-test list that is not the report': { exit: 1, report: report([ok('a'), bad('b')]), lastrun: lastRun(['a']) },
    'a failure with no failed test in the report': { exit: 1, report: report([ok('a'), ok('b')]), lastrun: lastRun(['b']) },
    'an interrupted first pass': { exit: 130, report: report([ok('a'), bad('b')]), lastrun: lastRun(['b']) },
  };
  for (const [name, first] of Object.entries(noRerun)) {
    test(`no rerun after ${name}`, () => {
      const run = runE2eStep([first, { exit: 0, report: report([ok('b')]), lastrun: lastRun([]) }]);
      assert.equal(run.status, first.exit, run.log);
      assert.equal(run.calls.length, 1, 'the first pass only');
      assert.ok(existsSync(join(run.temp, 'e2e-first-pass', 'test-results', 'trace-1.zip')), 'first pass kept');
    });
  }

  // The rerun exits 0 in each case, yet it did not prove the failed test passes.
  const notProven = {
    'selected no test': { exit: 0, report: report([]), lastrun: lastRun([]) },
    'skipped the failed test': { exit: 0, report: report([{ id: 'b', status: 'skipped' }]), lastrun: lastRun([]) },
    'ran another test': { exit: 0, report: report([ok('a')]), lastrun: lastRun([]) },
    'left no report': { exit: 0, lastrun: lastRun([]) },
    'left a malformed report': { exit: 0, report: '{', lastrun: lastRun([]) },
    'reported an error outside tests': { exit: 0, report: report([ok('b')], [{ message: 'Error: globalTeardown failed' }]), lastrun: lastRun([]) },
    'still counted a failure': { exit: 0, report: report([ok('b'), bad('c')]), lastrun: lastRun([]) },
  };
  for (const [name, rerun] of Object.entries(notProven)) {
    test(`a rerun that ${name} keeps the first failure`, () => {
      const run = runE2eStep([firstFail, rerun]);
      assert.equal(run.status, 1, run.log);
      assert.equal(run.calls.length, 2);
    });
  }

  test('the first pass is uploaded whenever it failed, even when the rerun turns the shard green', () => {
    const text = read('workflows/nightly.yml');
    const upload = text.match(/- uses: actions\/upload-artifact@\S+ # \S+\n {8}if: (.*)\n {8}with:\n {10}name: web-e2e-first-pass-.*\n {10}path: \$\{\{ runner\.temp \}\}\/e2e-first-pass\n/);
    assert.ok(upload, 'upload step of the first pass');
    const uploads = (first_status) => Boolean(evaluate(upload[1], { steps: { e2e: { outputs: { first_status } } } }));
    assert.deepEqual(['', '0', '1', '130'].map(uploads), [false, false, true, true]);
  });

  /** Runs the summary step over the reports left in RUNNER_TEMP; returns the markdown it writes. */
  function summary(reports, env = {}) {
    const temp = mkdtempSync(join(tmpdir(), 'nightly-summary-'));
    for (const [name, content] of Object.entries(reports)) writeFileSync(join(temp, name), content);
    const out = join(temp, 'summary.md');
    const result = spawnSync(process.env.WORKFLOW_TEST_BASH || 'bash', ['-e', '-c', nightlyRun('Resumo do E2E')], {
      cwd: temp, encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: out, PROJECT: 'iphone-12', SHARD: '2/5', ...env },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return readFileSync(out, 'utf8');
  }

  test('the summary counts a test the rerun skipped as failed and keeps the first pass result', () => {
    const text = summary(
      { 'e2e-first.json': report([ok('a'), bad('b'), bad('c'), { id: 'd', status: 'flaky' }]), 'e2e-rerun.json': report([ok('b'), { id: 'c', status: 'skipped' }]) },
      { OUTCOME: 'failure', FIRST_STATUS: '1', RERUN_STATUS: '0' },
    );
    assert.match(text, /Result: \*\*failure\*\*; first pass exit 1, rerun of failed tests exit 0/);
    assert.match(text, /\| 1 \| 2 \| 1 \| 0 \|/, 'passed a, flaky b and d, failed c');
    assert.match(text, /\*\*Failed tests\*\*\n\n- `a\.spec\.ts` — test c/);
  });

  test('the summary reports a malformed first report instead of crashing', () => {
    const text = summary({ 'e2e-first.json': '{"suites": [' }, { OUTCOME: 'failure', FIRST_STATUS: '1' });
    assert.match(text, /e2e-first\.json is not valid JSON/);
    assert.match(text, /No usable first pass JSON report/);
    assert.match(text, /first pass exit 1, no rerun/);
  });
});
