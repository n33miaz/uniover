import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../workflows/auto-release.yml', import.meta.url), 'utf8');

test('workflow hands the candidate to coordination with read-only permissions', () => {
  assert.doesNotMatch(workflow, /gh pr (?:create|merge)|git (?:commit|push|config)|RELEASE_TOKEN|:\s*write\b/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /pull-requests: read/);
  assert.match(workflow, /node .github\/scripts\/auto-release-gate\.mjs/);
});

const { evaluate, readGitHub, settings } = await import('./auto-release-gate.mjs');
const sha = 'a'.repeat(40);
const base = 'b'.repeat(40);
const other = 'c'.repeat(40);
const now = Date.parse('2026-12-21T12:00:00Z');
const tag = 'v0.89.3';

function run(head = sha, overrides = {}) {
  return {
    id: 42, head_sha: head, head_branch: 'develop', event: 'push',
    status: 'completed', conclusion: 'success', updated_at: '2026-12-21T08:00:00Z',
    ...overrides,
  };
}

function fixture(overrides = {}) {
  const {
    snapshot = { sha, tag, base, version: '0.89.3', subjects: ['fix(agent): retry'], files: ['apps/agent/src/uniover_agent/main.py'] },
    tips = [sha, sha],
    releases = [{ tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-16T20:07:00Z' }],
    prs = [],
    ci = [run()],
    nightly = [run(sha, { id: 43, event: 'workflow_dispatch', updated_at: '2026-12-21T09:00:00Z' })],
    deploy = [run(base)],
    minHours = 0,
    maxPerDay = 0,
  } = overrides;
  let tipIndex = 0;
  return evaluate({
    snapshot, now, minHours, maxPerDay,
    tip: () => tips[tipIndex++],
    releases: () => releases,
    openPullRequests: () => prs,
    runs(workflowName, head, event) {
      switch (workflowName) {
        case 'ci.yml':
          assert.equal(head, sha);
          assert.equal(event, 'push');
          return ci;
        case 'nightly.yml':
          assert.equal(head, sha);
          assert.equal(event, 'workflow_dispatch');
          return nightly;
        case 'deploy.yml':
          assert.equal(head, base, 'ordinary Deploy results never decide a release candidate');
          return deploy;
        default:
          throw new Error(`Unexpected workflow: ${workflowName}`);
      }
    },
  });
}

test('green CI and Nightly propose a patch for coordination and identify the audit range', () => {
  assert.deepEqual(fixture(), { state: 'audit-required', sha, base, tag, kind: 'patch', nightlyRun: 43 });
});

test('any conventional feature in the release range proposes a minor', () => {
  const snapshot = { sha, tag, base, version: '0.89.3', subjects: ['feat(web)!: change API', 'fix(agent): retry'], files: ['apps/agent/a.py'] };
  assert.equal(fixture({ snapshot }).kind, 'minor');
});

test('a non-feature subject containing feat still proposes a patch', () => {
  const snapshot = { sha, tag, base, version: '0.89.3', subjects: ['docs: explain feat(web): new setting'], files: ['apps/agent/a.py'] };
  assert.equal(fixture({ snapshot }).kind, 'patch');
});

const cases = [
  ['tip changed before evaluation', { tips: [other] }, /develop moved/],
  ['tip changed during evaluation', { tips: [sha, other] }, /develop moved/],
  ['nothing since the release', { snapshot: { sha: base, tag, base, version: '0.89.3', subjects: [], files: [] }, tips: [base] }, /no commits/],
  ['unpublished release version on develop',
    { snapshot: { sha, tag, base, version: '0.89.4', subjects: ['chore: release 0.89.4'], files: [] } }, /version/],
  ['published release missing', { releases: [] }, /published release/],
  ['draft release cannot count',
    { releases: [{ tag_name: tag, draft: true, published_at: '2026-12-16T20:07:00Z' }] }, /published release/],
  ['multiple release PRs require reconciliation',
    { prs: [{ title: 'chore: release 0.89.4' }, { title: 'chore: release 0.90.0' }] }, /release pull request/],
  ['prior release Deploy missing', { deploy: [] }, /previous release Deploy/],
  ['prior release Deploy unfinished', { deploy: [run(base, { status: 'in_progress' })] }, /previous release Deploy/],
  ['prior release Deploy failed', { deploy: [run(base, { conclusion: 'failure' })] }, /previous release Deploy/],
  ['CI missing', { ci: [] }, /CI/],
  ['CI latest rerun failed', { ci: [run(sha, { conclusion: 'failure' }), run()] }, /CI/],
  ['Nightly on older SHA', { nightly: [run(other, { event: 'workflow_dispatch' })] }, /Nightly/],
  ['scheduled Nightly has a floating checkout', { nightly: [run(sha, { event: 'schedule' })] }, /Nightly/],
  ['PR Nightly does not count', { nightly: [run(sha, { event: 'pull_request' })] }, /Nightly/],
  ['latest Nightly is red despite an older success', { nightly: [
    run(sha, { event: 'workflow_dispatch', conclusion: 'failure' }),
    run(sha, { event: 'workflow_dispatch' }),
  ] }, /Nightly/],
  ['latest Nightly is pending', { nightly: [run(sha, { event: 'workflow_dispatch', status: 'queued' })] }, /Nightly/],
  ['web-only changes since the release',
    { snapshot: { sha, tag, base, version: '0.89.3', subjects: ['feat(web): page'], files: ['apps/web/src/a.ts'] } }, /agent/],
  ['latest green run was too recent',
    { minHours: 2, nightly: [run(sha, { event: 'workflow_dispatch', updated_at: '2026-12-21T11:00:00Z' })] }, /green for/],
  ['daily release limit reached',
    { maxPerDay: 1, releases: [{ tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-21T03:00:00Z' }] }, /last 24 hours/],
];

for (const [name, overrides, reason] of cases) {
  test(name, () => {
    const result = fixture(overrides);
    assert.equal(result.state, 'waiting');
    assert.match(result.reason, reason);
  });
}

test('defaults never delay an eligible release', () => {
  assert.deepEqual(settings({}), { minHours: 0, maxPerDay: 0 });
  assert.deepEqual(settings({ MIN_GREEN_HOURS: '', MAX_RELEASES_PER_DAY: '' }), { minHours: 0, maxPerDay: 0 });
  assert.deepEqual(settings({ MIN_GREEN_HOURS: '2', MAX_RELEASES_PER_DAY: '1' }), { minHours: 2, maxPerDay: 1 });
  const justNow = [{ tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-21T11:59:00Z' }];
  const nightly = [run(sha, { id: 43, event: 'workflow_dispatch', updated_at: '2026-12-21T11:59:30Z' })];
  assert.equal(fixture({ ...settings({}), releases: justNow, nightly }).state, 'audit-required');
});

test('thresholds are configurable', () => {
  assert.equal(fixture({
    minHours: 1, maxPerDay: 2,
    nightly: [run(sha, { event: 'workflow_dispatch', updated_at: '2026-12-21T11:00:00Z' })],
    releases: [{ tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-21T03:00:00Z' }],
  }).state, 'audit-required');
});

test('an open release PR takes priority and can be rechecked without proposing another', () => {
  const prs = [{ number: 123, title: 'chore: release 0.89.4', draft: true }];
  assert.deepEqual(fixture({ prs }), {
    state: 'release-pr-open', pr: 123, sha, base, tag, kind: 'patch', nightlyRun: 43,
  });
  assert.equal(fixture({ prs, nightly: [] }).state, 'waiting');
});

test('malformed or unreadable evidence fails closed', () => {
  assert.throws(() => fixture({ ci: null }), /CI/);
  assert.throws(() => fixture({ nightly: [run(sha, { event: 'workflow_dispatch', updated_at: '' })] }), /timestamp/);
  assert.throws(() => fixture({ minHours: -1 }), /MIN_GREEN_HOURS/);
  assert.throws(() => fixture({ maxPerDay: 0.5 }), /MAX_RELEASES_PER_DAY/);
});

test('GitHub adapter uses read-only API calls and paginates open PRs and releases', () => {
  const calls = [];
  const github = readGitHub('.', 'owner/project', (command, args) => {
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    calls.push(args);
    if (args.includes('--paginate')) return '[["first"],["second"]]';
    if (args[1].endsWith('/git/ref/heads/develop')) return JSON.stringify({ object: { sha } });
    return JSON.stringify({ workflow_runs: [run()] });
  });
  assert.equal(github.tip(), sha);
  assert.deepEqual(github.releases(), ['first', 'second']);
  assert.deepEqual(github.openPullRequests(), ['first', 'second']);
  assert.deepEqual(github.runs('nightly.yml', sha, 'workflow_dispatch'), [run()]);
  assert.deepEqual(calls, [
    ['api', 'repos/owner/project/git/ref/heads/develop'],
    ['api', 'repos/owner/project/releases?per_page=100', '--paginate', '--slurp'],
    ['api', 'repos/owner/project/pulls?state=open&base=develop&per_page=100', '--paginate', '--slurp'],
    ['api', `repos/owner/project/actions/workflows/nightly.yml/runs?branch=develop&head_sha=${sha}&per_page=30&event=workflow_dispatch`],
  ]);
});

test('a GitHub API error is propagated', () => {
  const github = readGitHub('.', 'owner/project', () => { throw new Error('API unavailable'); });
  assert.throws(() => github.tip(), /API unavailable/);
});
