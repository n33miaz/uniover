// Tests of nightly-red-names.mjs with made-up reports, and of the steps of the notify job of nightly.yml that use it.
// Usage: node --test .github/scripts/nightly-red-names.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { collectAlerts, expectedParts, plain, render } from './nightly-red-names.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'nightly-red-names-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const needs = {
  plan: {
    result: 'success',
    outputs: {
      api_matrix: JSON.stringify({ include: [{ name: 'tv' }, { name: 'rest' }] }),
      e2e_matrix: JSON.stringify({ include: [1, 2].map((shard) => ({ project: 'phone', browser: 'webkit', shard, total: 2 })) }),
    },
  },
  api: { result: 'success' }, e2e: { result: 'failure' }, 'agent-full': { result: 'success' }, 'tv-launcher': { result: 'success' },
};

/** A Playwright report: { title: status } under one describe block. */
const playwright = (tests, errors = []) => JSON.stringify({
  errors,
  suites: [{
    title: 'tv.spec.ts', file: 'tv.spec.ts', specs: [],
    suites: [{
      title: 'remote', file: 'tv.spec.ts',
      specs: Object.entries(tests).map(([title, status]) => ({
        id: `id-${title}`, title, file: 'tv.spec.ts',
        tests: [{ projectName: 'phone', status, results: [{ error: { message: 'SECRET message' }, stdout: [{ text: 'SECRET output' }] }] }],
      })),
    }],
  }],
});
const junit = (...cases) => `<?xml version="1.0"?><testsuites><testsuite name="x">${cases.join('')}</testsuite></testsuites>`;
const good = (name) => `<testcase classname="N.Tests" name="${name}" time="0.1" />`;
const bad = (name, kind = 'failure') => `<testcase classname="N.Tests" name="${name}"><${kind} message="SECRET &lt;testcase&gt;">SECRET</${kind}></testcase>`;

const green = {
  'nightly-report-api-tv': { 'a.junit.xml': junit(good('Works')) },
  'nightly-report-api-rest': { 'a.junit.xml': junit(good('Works')), 'b.junit.xml': junit(good('Works')) },
  'nightly-report-e2e-phone-1': { 'e2e-first.json': playwright({ fine: 'expected' }) },
  'nightly-report-e2e-phone-2': { 'e2e-first.json': playwright({ fine: 'expected' }) },
  'nightly-report-agent-full': { 'agent-full.xml': junit(good('works')) },
  'nightly-report-tv-launcher': { 'TEST-x.xml': junit(good('works')) },
};

function reportsDir(parts) {
  const dir = mkdtempSync(join(temp, 'reports-'));
  for (const [part, files] of Object.entries(parts)) {
    mkdirSync(join(dir, part), { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, part, name), content);
  }
  return dir;
}
const text = (parts, options = {}) => render({ dir: reportsDir(parts), needs, alerts: [], ref: 'develop', ...options });
const e2e = (tests, rerun) => ({
  ...green,
  'nightly-report-e2e-phone-1': { 'e2e-first.json': playwright(tests), ...(rerun && { 'e2e-rerun.json': playwright(rerun) }) },
});
/** The alert of an earlier night, whose tests were `tests`. */
const night = (id, tests, options) => ({ run: String(id), text: `@owner failed in job(s): e2e. Run: x\n\n${text(e2e(tests), options)}` });

describe('the names in the alert', () => {
  test('a new red test is named by suite and marked as new', () => {
    const out = text(e2e({ breaks: 'unexpected', fine: 'expected' }), { alerts: [night(1, { other: 'unexpected' })] });
    assert.match(out, /1 failed \(1 new\)/);
    assert.match(out, /- Failed in `e2e phone`:\n {2}- `tv\.spec\.ts › remote › breaks`: new/);
    assert.doesNotMatch(out, /fine|other|SECRET|No report|Unreadable/);
  });

  test('a test that is red for several nights says in how many', () => {
    const alerts = [night(3, { breaks: 'unexpected' }), night(2, { other: 'unexpected' }), night(1, { breaks: 'unexpected' })];
    const out = text(e2e({ breaks: 'unexpected', fresh: 'unexpected' }), { alerts });
    assert.match(out, /2 failed \(1 new\)/);
    assert.match(out, /breaks`: red in 2 of the last 3 nightly alerts/);
    assert.ok(out.indexOf('fresh`: new') < out.indexOf('breaks`'), 'the new one comes first');
  });

  test('without an earlier alert that names tests, nothing is called new', () => {
    const out = text(e2e({ breaks: 'unexpected' }), { alerts: [{ run: '1', text: '@owner failed in job(s): e2e. Run: x' }] });
    assert.match(out, /breaks`: no earlier night to compare/);
    assert.match(out, /1 of the last 1 nightly alert\(s\) names no test/);
    assert.doesNotMatch(out, /\bnew\b/);
  });

  test('a test that passed in the second attempt is listed apart', () => {
    const out = text(e2e(
      { retried: 'flaky', rerun: 'unexpected', skipped: 'unexpected', broken: 'unexpected' },
      { rerun: 'expected', skipped: 'skipped', broken: 'unexpected' },
    ));
    assert.match(out, /2 failed, 2 passed only in the second attempt/);
    const [failed, second] = out.split('- Passed only in the second attempt in `e2e phone`:');
    assert.match(failed, /broken`[^]*skipped`/);
    assert.match(second, /rerun`\n[^]*retried`/);
    assert.doesNotMatch(failed, /rerun`|retried`/);
  });

  test('a test that only passed in the second attempt of an earlier night does not count as red there', () => {
    const out = text(e2e({ breaks: 'unexpected' }), { alerts: [night(1, { breaks: 'flaky' })] });
    assert.match(out, /breaks`: new/);
  });

  test('the JUnit reports of the other suites are read, without the arguments of a test', () => {
    const out = text({
      ...green,
      'nightly-report-api-tv': { 'a.junit.xml': junit(good('N.Tests.Works'), bad('N.Tests.Rejects(value: &quot;SECRET&quot;)'), bad('N.Tests.Rejects(value: 2)')) },
      'nightly-report-agent-full': { 'agent-full.xml': junit(bad('test_a[SECRET]'), bad('test_b', 'error')) },
      'nightly-report-tv-launcher': { 'TEST-x.xml': junit(bad('shows a &gt; b')).replace('</testsuite>', '<system-out><![CDATA[<testcase name="fake"><failure/></testcase>]]></system-out></testsuite>') },
    });
    assert.match(out, /4 failed/);
    assert.match(out, /- Failed in `api`:\n {2}- `N\.Tests\.Rejects`: /);
    assert.match(out, /- Failed in `agent-full`:\n {2}- `N\.Tests\.test_a`: .*\n {2}- `N\.Tests\.test_b`: /);
    assert.match(out, /- Failed in `tv-launcher`:\n {2}- `N\.Tests\.shows a > b`: /);
    assert.doesNotMatch(out, /SECRET|fake/);
  });

  test('reports with no red test say so', () => {
    assert.match(text(green), /no red test in the reports/);
    assert.equal(text(green).split('\n').length, 1);
  });

  test('an error outside the tests is said without its message', () => {
    const out = text({ ...green, 'nightly-report-e2e-phone-2': { 'e2e-first.json': playwright({}, [{ message: 'SECRET' }]) } });
    assert.match(out, /- Errors outside the tests in 1 part\(s\): `e2e \(phone 2\/2\)`/);
    assert.doesNotMatch(out, /SECRET/);
  });
});

describe('reports that are not there', () => {
  for (const [what, file, content] of [
    ['cut JSON', 'e2e-first.json', '{"suites": ['],
    ['other JSON', 'e2e-first.json', 'null'],
    ['JSON with odd suites', 'e2e-first.json', '{"suites":[null]}'],
  ]) {
    test(`a broken report (${what}) takes one line and hides nothing`, () => {
      const out = text({ ...e2e({ breaks: 'unexpected' }), 'nightly-report-e2e-phone-2': { [file]: content } });
      assert.match(out, /breaks`/);
      assert.match(out, /- Unreadable report in 1 part\(s\): `e2e \(phone 2\/2\)`/);
    });
  }

  test('a cut XML report still names the tests of the other files', () => {
    const out = text({ ...green, 'nightly-report-api-rest': { 'a.junit.xml': '<testsuites><testsuite>', 'b.junit.xml': junit(bad('Fails')) } });
    assert.match(out, /`N\.Tests\.Fails`/);
    assert.match(out, /- Unreadable report in 1 part\(s\): `api \(rest\)`/);
  });

  test('a broken second pass keeps the failures of the first', () => {
    const parts = e2e({ breaks: 'unexpected' });
    parts['nightly-report-e2e-phone-1']['e2e-rerun.json'] = '{';
    assert.match(text(parts), /breaks`[^]*Unreadable report in 1 part\(s\): `e2e \(phone 1\/2\)`/);
  });

  test('missing parts take one line', () => {
    const { 'nightly-report-api-tv': _, 'nightly-report-tv-launcher': __, ...rest } = e2e({ breaks: 'unexpected' });
    const out = text(rest);
    assert.match(out, /breaks`/);
    assert.match(out, /- No report from 2 part\(s\): `api \(tv\)`, `tv-launcher`$/m);
  });

  test('many missing parts are counted', () => {
    const out = text({ 'nightly-report-agent-full': green['nightly-report-agent-full'], 'nightly-report-other': green['nightly-report-agent-full'] }, {
      needs: { plan: { outputs: { api_matrix: JSON.stringify({ include: 'abcdefgh'.split('').map((name) => ({ name })) }), e2e_matrix: '' } } },
    });
    assert.match(out, /- No report from 10 part\(s\): `api \(a\)`, .*`api \(e\)` and 5 more$/m);
  });

  test('a lone report, which the download leaves without a folder, is read', () => {
    const dir = mkdtempSync(join(temp, 'lone-'));
    writeFileSync(join(dir, 'e2e-first.json'), playwright({ breaks: 'unexpected' }));
    const out = render({ dir, needs, alerts: [], ref: 'develop' });
    assert.match(out, /Failed in `e2e phone`:\n.*breaks`/);
    assert.match(out, /- Only one part left a report/);
  });

  test('no report at all gives no text', () => {
    assert.equal(text({}), '');
    assert.equal(render({ dir: join(temp, 'absent'), needs, alerts: [], ref: 'develop' }), '');
  });

  test('earlier alerts that cannot be read are said and hide nothing', () => {
    const out = text(e2e({ breaks: 'unexpected' }), { alerts: null });
    assert.match(out, /breaks`: no earlier night to compare/);
    assert.match(out, /- The earlier alerts could not be read/);
  });

  test('a run without its plan expects the parts by job', () => {
    assert.deepEqual([...expectedParts({}).values()], ['api', 'e2e', 'agent-full', 'tv-launcher']);
  });
});

describe('the limit of lines', () => {
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`red ${String(n).padStart(2, '0')}`, 'unexpected']));

  test('more tests than the limit end with how many are left', () => {
    const { 'nightly-report-api-tv': _, ...parts } = e2e({ ...many, once: 'flaky' });
    const out = text(parts, { maxLines: 12 });
    assert.equal(out.split('\n').length, 12);
    assert.equal((out.match(/`tv\.spec\.ts/g) ?? []).length, 8);
    assert.match(out, /\n- and 23 more \(22 failed\)\n- No report from 1 part/);
  });

  test('a list that fits is not cut', () => {
    assert.doesNotMatch(text(e2e(many)), / more/);
  });

  test('a night whose list was cut is said', () => {
    const out = text(e2e({ 'red 29': 'unexpected' }), { alerts: [night(1, many, { maxLines: 12 })] });
    assert.match(out, /- 1 of the last 1 nightly alert\(s\) names only part of its red tests/);
  });
});

describe('a name is plain text', () => {
  for (const [what, name] of [
    ['a mention', 'greets @someone'],
    ['a code mark', 'a ` @someone `` b'],
    ['a link', '[x](https://example.com) <a href="x">'],
    ['a block of the page', 'x\n\n# title\n```\n- [ ] item\r\n</details><!--'],
  ]) {
    test(what, () => {
      const out = text(e2e({ [name]: 'unexpected' }));
      assert.equal(out.split('\n').length, 3, 'heading, suite and one line of test');
      assert.match(out.split('\n')[2], /^ {2}- `[^`]+`: no earlier night to compare$/, 'the whole name is inside one code span');
      assert.match(text(e2e({ [name]: 'unexpected' }), { alerts: [night(1, { [name]: 'unexpected' })] }), /red in 1 of the last 1/);
    });
  }
  test('control marks go and a long name is cut', () => {
    assert.equal(plain('a\u202Eb\u0000c'), '`a b c`');
    assert.equal([...plain('x'.repeat(500))].length, 202);
    assert.equal(plain(' '), '`(no name)`');
  });
});

describe('the earlier alerts', () => {
  const bot = { login: 'github-actions[bot]' };
  const failed = (id, tail = '') => `@owner the nightly run of commit abc (event schedule) failed in job(s): e2e. Run: https://x/actions/runs/${id}${tail}`;
  const section = '\n\n**Red tests on `develop`**: no red test in the reports.';
  const github = (issues, comments) => (path) => {
    if (path.includes('/comments')) return comments[path.match(/issues\/(\d+)/)[1]] ?? [];
    return issues;
  };

  test('come from the alert of the nightly only, newest first, one for each run', () => {
    const issues = [
      { number: 9, title: 'Deploy failed', user: bot, comments: 0, body: failed(90) },
      { number: 8, title: 'Nightly run failed', user: bot, comments: 5, body: failed(80) },
      { number: 7, title: 'Rodada noturna falhou', user: bot, comments: 0, body: failed(70) },
      { number: 6, title: 'Nightly run failed', user: { login: 'someone' }, comments: 0, body: failed(60) },
    ];
    const comments = { 8: [
      { user: bot, body: failed(81) },
      { user: { login: 'someone' }, body: failed(82) },
      { user: bot, body: failed(81, section) },
      { user: bot, body: failed(83, section.replace('develop', 'other')) },
      { user: bot, body: 'Nightly run succeeded. Run: https://x/actions/runs/84' },
      { user: bot, body: failed(85) },
    ] };
    const alerts = collectAlerts(github(issues, comments), { repo: 'o/r', run: '85', nights: 7 });
    assert.deepEqual(alerts.map(({ run }) => run), ['81', '80', '70']);
    assert.ok(alerts[0].text.endsWith(section), 'the last record of a run counts');
    assert.equal(collectAlerts(github(issues, comments), { repo: 'o/r', run: '85', nights: 2 }).length, 2);
  });
});

describe('the command and the notify job', () => {
  const run = (env) => spawnSync(process.execPath, [join(here, 'nightly-red-names.mjs'), reportsDir(e2e({ breaks: 'unexpected' }))], {
    encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1', GITHUB_REF_NAME: 'develop', NEEDS: JSON.stringify(needs), ...env },
  });

  test('a gh that fails and settings that are not numbers do not make it fail', () => {
    // An empty PATH has no gh.
    const result = run({ PATH: temp, NIGHTS: 'x', MAX_LINES: '-1' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /breaks`[^]*The earlier alerts could not be read/);
  });

  const workflow = readFileSync(join(here, '../workflows/nightly.yml'), 'utf8').replace(/\r\n/g, '\n');
  const notify = workflow.slice(workflow.indexOf('\n  notify:\n'));

  /** Runs the step that writes the alert with a stand-in for gh; returns the calls that write. */
  function alert({ report, open = '', results = { api: { result: 'success' }, e2e: { result: 'failure' } } }) {
    const dir = mkdtempSync(join(temp, 'notify-'));
    const lines = notify.slice(notify.indexOf('- name: Abrir, comentar ou fechar')).split('        run: |\n')[1];
    writeFileSync(join(dir, 'step.sh'), lines.split('\n').map((line) => line.slice(10)).join('\n'));
    writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash
if [ "$2" = list ]; then echo '${open ? JSON.stringify([{ number: open, title: 'Nightly run failed' }]) : '[]'}'; exit; fi
printf '%s\\n' "$@" >> "${dir}/calls"
echo -- >> "${dir}/calls"
`, { mode: 0o755 });
    writeFileSync(join(dir, 'calls'), '');
    if (report !== undefined) writeFileSync(join(dir, 'red-tests.md'), report);
    const result = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, NEEDS: JSON.stringify(results), MENTION: 'owner', SHA: 'abcdef0123456789',
        GITHUB_SERVER_URL: 'https://x', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '5', GITHUB_EVENT_NAME: 'schedule',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(dir, 'calls'), 'utf8');
  }
  const today = '@owner the nightly run of commit abcdef012345 (event schedule) failed in job(s): e2e. Run: https://x/o/r/actions/runs/5';

  test('without a report the alert has the text it always had', () => {
    for (const report of [undefined, '']) {
      assert.equal(alert({ report }), `issue\ncreate\n--title\nNightly run failed\n--body\n${today}\n--\n`);
      assert.equal(alert({ report, open: 7 }), `issue\ncomment\n7\n--body\n${today}\n--\n`);
    }
  });

  test('with a report its text follows, unchanged', () => {
    const report = '**Red tests**: 1\n- `a $(touch x) $HOME`';
    assert.equal(alert({ report }), `issue\ncreate\n--title\nNightly run failed\n--body\n${today}\n\n${report}\n--\n`);
  });

  test('a green run closes the alert and a cancelled one touches nothing', () => {
    const all = (result) => ({ api: { result: 'success' }, e2e: { result } });
    assert.match(alert({ open: 7, results: all('success') }), /^issue\ncomment\n7\n[^]*issue\nclose\n7\n/);
    assert.equal(alert({ open: 7, results: all('cancelled') }), '');
  });

  test('the steps before the alert can neither fail nor outlast the job', () => {
    const steps = notify.slice(0, notify.indexOf('- name: Abrir, comentar ou fechar')).split(/^ {6}- /m).slice(1);
    assert.equal(steps.length, 3);
    for (const step of steps) {
      assert.match(step, /^ {8}if: contains\(needs\.\*\.result, 'failure'\)$/m);
      assert.match(step, /^ {8}continue-on-error: true$/m);
      assert.match(step, /^ {8}timeout-minutes: 1$/m);
    }
    assert.match(notify, /^ {4}permissions:\n {6}issues: write\n {4}steps:$/m);
  });

  test('every part that the script expects uploads its report, even when it fails', () => {
    const uploads = [...workflow.matchAll(/^ {8}if: (.*)\n {8}with:\n {10}name: (nightly-report-.*)$/gm)].map(([, when, name]) => [when, name]);
    assert.deepEqual(uploads, [
      ['always()', 'nightly-report-api-${{ matrix.name }}'],
      ['always()', 'nightly-report-e2e-${{ matrix.project }}-${{ matrix.shard }}'],
      ['always()', 'nightly-report-agent-full'],
      ['always()', 'nightly-report-tv-launcher'],
    ]);
    assert.deepEqual([...expectedParts(needs).keys()], [
      'nightly-report-api-tv', 'nightly-report-api-rest', 'nightly-report-e2e-phone-1', 'nightly-report-e2e-phone-2',
      'nightly-report-agent-full', 'nightly-report-tv-launcher',
    ]);
  });
});
