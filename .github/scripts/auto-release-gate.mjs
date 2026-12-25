import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conventionalCommit, highestTag, modulesForFile, readVersion } from '../../scripts/release-version.mjs';

const branch = 'develop';
const shaPattern = /^[0-9a-f]{40}$/;
const maxRuns = 100;

function waiting(reason) {
  return { state: 'waiting', reason };
}

function list(values, label) {
  if (!Array.isArray(values)) throw new Error(`Invalid ${label} response`);
  return values;
}

// GitHub lists workflow runs newest first. A newer pending or failed run holds the commit.
function runsOf(values, sha, label, events) {
  return list(values, label).filter((run) =>
    run.head_sha === sha && run.head_branch === branch && events.includes(run.event));
}

function green(run) {
  return run?.status === 'completed' && run.conclusion === 'success';
}

// Why this run counts as red, or null. A run cancelled in the queue started no job and tested nothing. One cancelled
// after that can hide a failed job. A retry (run_attempt > 1) replaces a finished result, so it is waited for.
function redReason(run, startedJobs) {
  if (run.status !== 'completed') return run.run_attempt > 1 ? 'is being retried' : null;
  if (run.conclusion === 'success') return null;
  if (run.conclusion !== 'cancelled') return `ended with ${run.conclusion}`;
  return startedJobs(run.id) > 0 ? 'was interrupted' : null;
}

// The newest commit with both checks green. A red run holds every older commit, because a release also contains the
// newer ones; only a newer commit with both checks green releases them. A later green push CI alone does not prove the
// fix: it compares with the last finished run, red or green (ci-push-base.sh), and skips the areas it did not touch.
function findCandidate(commits, scope, checks, startedJobs) {
  for (const sha of commits) {
    const found = checks.map((check) => ({ ...check, runs: runsOf(check.values, sha, check.label, [check.event]) }));
    for (const { label, runs } of found) {
      for (const run of runs) {
        const why = redReason(run, startedJobs);
        if (why) {
          return { reason: `The ${label} on ${sha.slice(0, 9)} ${why} (run ${run.id}) and no newer commit has both a green push CI and a green manual Nightly. It holds every older commit.` };
        }
        if (green(run)) break;
      }
    }
    if (found.every(({ runs }) => green(runs[0]))) return { sha, runs: found.map(({ runs }) => runs[0]) };
  }

  const [ci, nightly] = checks.map(({ values, label, event }) => commits.flatMap((sha) => runsOf(values, sha, label, [event])));
  const missing = [];
  if (!ci.some(green)) missing.push(`No green push CI on ${scope}.`);
  if (!nightly.some(green)) missing.push(`No manual Nightly ${nightly.length === 0 ? 'ran' : 'finished'} on ${scope}.`);
  return { reason: missing.join(' ') || `No single commit in ${scope} has both a green push CI and a green manual Nightly.` };
}

function timestamp(value) {
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error('Invalid release or workflow timestamp');
  return result;
}

// The two delays are off by default (0): an eligible release is never delayed. The search limit is how many of the
// newest commits are examined; one page of 100 runs per workflow has to cover them.
export function settings(env) {
  const number = (value, fallback = 0) => (value == null || value === '' ? fallback : Number(value));
  return {
    minHours: number(env.MIN_GREEN_HOURS),
    maxPerDay: number(env.MAX_RELEASES_PER_DAY),
    searchLimit: number(env.CANDIDATE_SEARCH_LIMIT, 60),
  };
}

export function evaluate({
  snapshot, now, minHours, maxPerDay, searchLimit, tip, releases, openPullRequests, runs, startedJobs, commitsBetween,
}) {
  for (const [name, value] of Object.entries({ MIN_GREEN_HOURS: minHours, MAX_RELEASES_PER_DAY: maxPerDay })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  }
  if (!Number.isSafeInteger(searchLimit) || searchLimit < 1 || searchLimit > maxRuns) {
    throw new Error(`CANDIDATE_SEARCH_LIMIT must be an integer from 1 to ${maxRuns}`);
  }

  const { sha, tag, base, version, subjects, files, commits } = snapshot;
  if (tip() !== sha) return waiting('develop moved or the checkout is stale. Check the current tip.');
  if (!tag || !base) return waiting('No stable release tag in develop history to use as the audit baseline.');
  if (tag !== `v${version}`) return waiting('The develop version differs from the last stable tag. Check the previous release.');
  if (sha === base || subjects.length === 0) return waiting('There are no commits since the last release.');

  if (!files.some((file) => modulesForFile(file).includes('agent'))) {
    return waiting('No agent changes since the last published release.');
  }

  const releasePRs = list(openPullRequests(), 'open pull request')
    .filter(({ title }) => title.startsWith('chore: release'));
  if (releasePRs.length > 1) return waiting('More than one release pull request is open. Coordination must reconcile them.');
  const [releasePR] = releasePRs;
  if (releasePR && (!Number.isSafeInteger(releasePR.number) || releasePR.number < 1)) {
    throw new Error('Invalid release pull request number');
  }
  const published = list(releases(), 'release').filter((release) =>
    release.draft === false && release.prerelease === false && release.published_at != null);
  if (!published.some((release) => release.tag_name === tag)) {
    return waiting('The previous tag has no published release. Wait for publication.');
  }
  const recent = published.filter((release) => now - timestamp(release.published_at) < 86_400_000).length;
  if (maxPerDay > 0 && recent >= maxPerDay) return waiting(`${recent} stable release(s) in the last 24 hours. Limit: ${maxPerDay}.`);

  // A manual run that only builds the image (image_only in deploy.yml, which gives it this title) deployed nothing.
  const [deploy] = runsOf(runs('deploy.yml', base), base, 'Deploy', ['push', 'workflow_dispatch'])
    .filter((run) => run.display_title !== 'Build image only');
  if (!green(deploy)) return waiting('Wait for the previous release Deploy to complete successfully.');

  const scope = commits.length > searchLimit
    ? `the last ${searchLimit} of ${commits.length} commits since ${tag}`
    : `the ${commits.length} commit${commits.length === 1 ? '' : 's'} since ${tag}`;
  // Manual Nightly checks out the event SHA. A scheduled Nightly can check out a floating develop ref.
  const candidate = findCandidate(commits.slice(0, searchLimit), scope, [
    { label: 'push CI', event: 'push', values: runs('ci.yml', null, 'push') },
    { label: 'manual Nightly', event: 'workflow_dispatch', values: runs('nightly.yml', null, 'workflow_dispatch') },
  ], startedJobs);
  if (candidate.reason) return waiting(candidate.reason);
  const [ci, nightly] = candidate.runs;
  if (!Number.isSafeInteger(nightly.id) || nightly.id < 1) throw new Error('Invalid Nightly run ID');
  const greenFor = now - Math.max(timestamp(ci.updated_at), timestamp(nightly.updated_at));
  if (greenFor < minHours * 3_600_000) return waiting(`CI and Nightly must be green for ${minHours} hour(s).`);
  if (tip() !== sha) return waiting('develop moved while evaluating the candidate. Check the current tip.');

  const kind = subjects.some((subject) => conventionalCommit(subject)?.type === 'feat') ? 'minor' : 'patch';
  const evidence = { sha: candidate.sha, base, tag, kind, nightlyRun: nightly.id };
  // The release PR merges into develop, so a release always contains the tip. An older commit is only a lead: the audited
  // range matches the released one again when merges stop and the tip itself is green.
  if (candidate.sha !== sha) {
    const behind = commitsBetween(candidate.sha, sha);
    return { state: 'merge-hold-required', tip: sha, behind, ...(releasePR && { pr: releasePR.number }), ...evidence };
  }
  if (releasePR) return { state: 'release-pr-open', pr: releasePR.number, ...evidence };
  return { state: 'audit-required', ...evidence };
}

function read(command, args, root) {
  return execFileSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
}

function readSnapshot(root) {
  const git = (...args) => read('git', args, root);
  const sha = git('rev-parse', 'HEAD');
  const tag = highestTag(root);
  const base = tag && git('rev-parse', `${tag}^{commit}`);
  const ancestor = base && git('merge-base', base, sha) === base;
  return {
    sha, tag, base: ancestor ? base : null, version: readVersion(root),
    subjects: ancestor ? git('log', '--format=%s', `${base}..${sha}`).split(/\r?\n/) : [],
    files: ancestor ? git('diff', '--name-only', `${base}..${sha}`).split(/\r?\n/).filter(Boolean) : [],
    // Newest first, only commits that were a develop tip.
    commits: ancestor ? git('log', '--first-parent', '--format=%H', `${base}..${sha}`).split(/\r?\n/).filter(Boolean) : [],
  };
}

export function readGitHub(root, repo, command = read) {
  const api = (path, ...flags) => JSON.parse(command('gh', ['api', `repos/${repo}/${path}`, ...flags], root));
  const pages = (path, label) => list(api(path, '--paginate', '--slurp'), label)
    .flatMap((page) => list(page, label));
  return {
    tip() {
      const sha = api(`git/ref/heads/${branch}`).object?.sha;
      if (!shaPattern.test(sha)) throw new Error('Invalid develop ref response');
      return sha;
    },
    releases: () => pages('releases?per_page=100', 'release'),
    openPullRequests: () => pages(`pulls?state=open&base=${branch}&per_page=100`, 'open pull request'),
    // Without a commit: one page with the newest runs of the branch.
    runs(workflow, sha, event) {
      const query = new URLSearchParams({ branch, per_page: sha ? '30' : String(maxRuns) });
      if (sha) query.set('head_sha', sha);
      if (event) query.set('event', event);
      return api(`actions/workflows/${workflow}/runs?${query}`).workflow_runs;
    },
    startedJobs(id) {
      const count = api(`actions/runs/${id}/jobs?per_page=1`).total_count;
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid workflow jobs response');
      return count;
    },
  };
}

export function format(result, repo) {
  if (result.state === 'waiting') return `## Release candidate\n\n${result.reason}\n`;
  if (result.state === 'merge-hold-required') {
    const ahead = `${result.behind} commit${result.behind === 1 ? '' : 's'}`;
    return [
      '## Green commit behind the develop tip: merge hold required',
      '',
      `- Newest green commit: ${result.sha}`,
      `- Develop tip: ${result.tip} (${ahead} ahead)`,
      `- Audit baseline: ${result.tag} (${result.base})`,
      `- Suggested bump up to the tip: ${result.kind}`,
      `- Nightly: https://github.com/${repo}/actions/runs/${result.nightlyRun}`,
      ...(result.pr ? [`- Open release PR: #${result.pr}`] : []),
      '',
      `A release merges into develop, so it would also contain the ${ahead} after the green one. Do not prepare or merge a release PR from this result.`,
      'Hold merges, get a green push CI and a green manual Nightly on the tip, and run the gate again. The audit must reach that tip.',
      'See .github/release-coordination.md for the release-first sequence.',
      '',
    ].join('\n');
  }
  const heading = result.state === 'release-pr-open'
    ? `## Release PR #${result.pr} has priority`
    : '## Release candidate awaiting independent security audit';
  return [
    heading,
    '',
    `- Suggested bump: ${result.kind}`,
    `- Audit baseline: ${result.tag} (${result.base})`,
    `- Develop tip: ${result.sha}`,
    `- Nightly: https://github.com/${repo}/actions/runs/${result.nightlyRun}`,
    '',
    'The coordinator must verify the independent security audit covers this range before opening or merging the release PR.',
    'See .github/release-coordination.md for the release-first sequence.',
    '',
  ].join('\n');
}

function main() {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const repo = process.env.GH_REPO || 'n33miaz/uniover';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Invalid GH_REPO');
  const result = evaluate({
    snapshot: readSnapshot(root),
    now: Date.now(),
    ...settings(process.env),
    ...readGitHub(root, repo),
    commitsBetween: (from, to) => Number(read('git', ['rev-list', '--count', `${from}..${to}`], root)),
  });
  const summary = format(result, repo);
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
