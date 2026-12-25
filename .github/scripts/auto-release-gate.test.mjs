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

const { evaluate, format, readGitHub, settings } = await import('./auto-release-gate.mjs');
const sha = 'a'.repeat(40);
const base = 'b'.repeat(40);
const other = 'c'.repeat(40);
const older = 'd'.repeat(40);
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
    searchLimit = 60,
    startedJobs = () => 0,
  } = overrides;
  let tipIndex = 0;
  const ofCommit = (values, head) => (head ? values.filter((value) => value.head_sha === head) : values);
  return evaluate({
    snapshot: { commits: [sha], ...snapshot }, now, minHours, maxPerDay, searchLimit, startedJobs,
    commitsBetween: (from, to) => snapshot.commits.indexOf(from) - snapshot.commits.indexOf(to),
    tip: () => tips[tipIndex++],
    releases: () => releases,
    openPullRequests: () => prs,
    runs(workflowName, head, event) {
      switch (workflowName) {
        case 'ci.yml':
          assert.equal(event, 'push');
          return ofCommit(ci, head);
        case 'nightly.yml':
          assert.equal(event, 'workflow_dispatch');
          return ofCommit(nightly, head);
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
  ['only an image was built for the prior release', { deploy: [run(base, { event: 'workflow_dispatch', display_title: 'Build image only' })] }, /previous release Deploy/],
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

// Newest first: the tip, then `other`, then `older`.
const history = {
  sha, tag, base, version: '0.89.3', commits: [sha, other, older],
  subjects: ['feat(web): page', 'fix(agent): retry', 'fix(api): query'], files: ['apps/agent/a.py'],
};
const pending = { status: 'in_progress', conclusion: null };
const nightlyRun = (head, overrides = {}) => run(head, { id: 43, event: 'workflow_dispatch', ...overrides });
const search = (overrides) => fixture({ snapshot: history, ...overrides });
const held = { state: 'merge-hold-required', tip: sha, base, tag, kind: 'minor', nightlyRun: 43 };

test('a pending tip reports the older green commit, the tip and the distance', () => {
  const evidence = { ci: [run(sha, pending), run(other), run(older)], nightly: [nightlyRun(sha, pending), nightlyRun(older)] };
  assert.deepEqual(search(evidence), { ...held, sha: older, behind: 2 });
  // The bump covers the whole range a release would contain, so the feature after the commit counts.
  assert.deepEqual(search({ ...evidence, prs: [{ number: 123, title: 'chore: release 0.89.4' }] }),
    { ...held, sha: older, behind: 2, pr: 123 });
});

test('the report of an older commit asks for a merge hold and never for a release', () => {
  const text = format(search({ ci: [run(older)], nightly: [nightlyRun(older)] }), 'owner/project');
  assert.match(text, new RegExp(`Newest green commit: ${older}`));
  assert.match(text, new RegExp(`Develop tip: ${sha} \\(2 commits ahead\\)`));
  assert.match(text, /Do not prepare or merge a release PR/);
  assert.doesNotMatch(text, /awaiting independent security audit/);
});

test('a green CI without a manual Nightly names the missing Nightly', () => {
  const { state, reason } = search({ ci: [run(), run(other)], nightly: [] });
  assert.equal(state, 'waiting');
  assert.match(reason, /No manual Nightly ran on the 3 commits since v0\.89\.3/);
  assert.doesNotMatch(reason, /push CI/);
});

test('nothing green names both missing pieces', () => {
  const { state, reason } = search({ ci: [run(sha, pending)], nightly: [nightlyRun(sha, pending)] });
  assert.equal(state, 'waiting');
  assert.match(reason, /No green push CI on the 3 commits/);
  assert.match(reason, /No manual Nightly finished on the 3 commits/);
});

test('green runs on different commits do not add up to a candidate', () => {
  const { state, reason } = search({ ci: [run()], nightly: [nightlyRun(older)] });
  assert.equal(state, 'waiting');
  assert.match(reason, /No single commit .* has both/);
});

const failed = { conclusion: 'failure' };
const holds = [
  ['Nightly failed after the green commit',
    { ci: [run(sha), run(other), run(older)], nightly: [nightlyRun(other, { id: 44, ...failed }), nightlyRun(older)] },
    /manual Nightly on c{9} ended with failure \(run 44\)/],
  ['CI failed after the green commit',
    { ci: [run(other, { id: 45, ...failed }), run(older)], nightly: [nightlyRun(older)] },
    /push CI on c{9} ended with failure \(run 45\)/],
  ['a later green CI alone does not prove a red one fixed',
    { ci: [run(sha), run(other, failed), run(older)], nightly: [nightlyRun(older)] }, /push CI on c{9}/],
  ['a run queued after a failure on the same commit does not hide it',
    { ci: [run(other), run(older)], nightly: [nightlyRun(other, pending), nightlyRun(other, failed), nightlyRun(older)] },
    /manual Nightly on c{9} ended with failure/],
  ['a retry in progress is waited for',
    { ci: [run(other), run(older)], nightly: [nightlyRun(other, { ...pending, run_attempt: 2 }), nightlyRun(older)] },
    /manual Nightly on c{9} is being retried/],
  ['a run cancelled after its jobs started counts as red',
    { ci: [run(older)], nightly: [nightlyRun(other, { conclusion: 'cancelled' }), nightlyRun(older)], startedJobs: () => 26 },
    /manual Nightly on c{9} was interrupted/],
];

for (const [name, evidence, reason] of holds) {
  test(name, () => {
    const result = search(evidence);
    assert.equal(result.state, 'waiting');
    assert.match(result.reason, reason);
  });
}

test('a fully green commit after the failure releases the hold', () => {
  const ci = [run(sha, pending), run(other), run(older, failed)];
  assert.deepEqual(search({ ci, nightly: [nightlyRun(other), nightlyRun(older, failed)] }), { ...held, sha: other, behind: 1 });
});

test('a run cancelled in the queue tested nothing and holds nothing', () => {
  const nightly = [nightlyRun(other, { id: 44, conclusion: 'cancelled' }), nightlyRun(older)];
  const asked = [];
  const startedJobs = (id) => { asked.push(id); return 0; };
  assert.deepEqual(search({ ci: [run(older)], nightly, startedJobs }), { ...held, sha: older, behind: 2 });
  assert.deepEqual(asked, [44]);
});

test('the search stops at the limit and says how far it went', () => {
  const evidence = { ci: [run(older)], nightly: [nightlyRun(older)] };
  const { state, reason } = search({ ...evidence, searchLimit: 2 });
  assert.equal(state, 'waiting');
  assert.match(reason, /the last 2 of 3 commits/);
  assert.equal(search({ ...evidence, searchLimit: 3 }).state, 'merge-hold-required');
  for (const searchLimit of [0, 101, 1.5]) assert.throws(() => search({ searchLimit }), /CANDIDATE_SEARCH_LIMIT/);
});

test('defaults never delay an eligible release', () => {
  assert.deepEqual(settings({}), { minHours: 0, maxPerDay: 0, searchLimit: 60 });
  assert.deepEqual(settings({ MIN_GREEN_HOURS: '', MAX_RELEASES_PER_DAY: '', CANDIDATE_SEARCH_LIMIT: '' }),
    { minHours: 0, maxPerDay: 0, searchLimit: 60 });
  assert.deepEqual(settings({ MIN_GREEN_HOURS: '2', MAX_RELEASES_PER_DAY: '1', CANDIDATE_SEARCH_LIMIT: '30' }),
    { minHours: 2, maxPerDay: 1, searchLimit: 30 });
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
    if (args[1].includes('/jobs?')) return JSON.stringify({ total_count: 26, jobs: [] });
    return JSON.stringify({ workflow_runs: [run()] });
  });
  assert.equal(github.tip(), sha);
  assert.deepEqual(github.releases(), ['first', 'second']);
  assert.deepEqual(github.openPullRequests(), ['first', 'second']);
  assert.deepEqual(github.runs('nightly.yml', sha, 'workflow_dispatch'), [run()]);
  assert.deepEqual(github.runs('ci.yml', null, 'push'), [run()]);
  assert.equal(github.startedJobs(42), 26);
  assert.deepEqual(calls, [
    ['api', 'repos/owner/project/git/ref/heads/develop'],
    ['api', 'repos/owner/project/releases?per_page=100', '--paginate', '--slurp'],
    ['api', 'repos/owner/project/pulls?state=open&base=develop&per_page=100', '--paginate', '--slurp'],
    ['api', `repos/owner/project/actions/workflows/nightly.yml/runs?branch=develop&per_page=30&head_sha=${sha}&event=workflow_dispatch`],
    ['api', 'repos/owner/project/actions/workflows/ci.yml/runs?branch=develop&per_page=100&event=push'],
    ['api', 'repos/owner/project/actions/runs/42/jobs?per_page=1'],
  ]);
});

test('a GitHub API error is propagated', () => {
  const github = readGitHub('.', 'owner/project', () => { throw new Error('API unavailable'); });
  assert.throws(() => github.tip(), /API unavailable/);
});

test('the title the gate leaves out is the one a build without a deploy gets', () => {
  const deploy = readFileSync(new URL('../workflows/deploy.yml', import.meta.url), 'utf8');
  assert.match(deploy, /^run-name: \$\{\{ inputs\.image_only && !inputs\.alert_drill && 'Build image only' \|\| '' \}\}$/m);
});
