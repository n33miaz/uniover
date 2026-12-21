// Tests for what holds or frees the GitHub Actions runners: the concurrency groups, the jobs a closed pull request must
// not start, and when the deploy needs its notify job. The expressions are read from the workflows and evaluated.
// Usage: node --test .github/scripts/workflow-queue.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  for (const file of ['codeql.yml', 'scorecard.yml']) {
    test(`${file}: a newer develop push cancels the older one`, () => {
      assert.ok(replaces(concurrency(file), push('develop'), push('develop')));
    });
  }

  test('ci.yml: a newer develop push neither cancels nor replaces the older run', () => {
    const queue = concurrency('ci.yml');
    assert.ok(!replaces(queue, push('develop'), push('develop')));
    assert.ok(!queue.of(push('develop')).cancels);
    assert.ok(!shares(queue, push('develop'), push('develop')));
  });

  for (const file of ['codeql.yml', 'ci.yml', 'nightly.yml']) {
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

  test('ci.yml: the run of a release push is never cancelled, its deploy needs the result', () => {
    const queue = concurrency('ci.yml');
    const release = () => push('develop', 'chore: release 1.2.3');
    assert.ok(!shares(queue, push('develop'), release()));
    assert.ok(!shares(queue, release(), release()));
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
