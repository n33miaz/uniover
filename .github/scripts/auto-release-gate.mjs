import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conventionalCommit, highestTag, modulesForFile, readVersion } from '../../scripts/release-version.mjs';

const branch = 'develop';
const shaPattern = /^[0-9a-f]{40}$/;

function waiting(reason) {
  return { state: 'waiting', reason };
}

function list(values, label) {
  if (!Array.isArray(values)) throw new Error(`Invalid ${label} response`);
  return values;
}

// GitHub lists workflow runs newest first. A newer pending or failed run holds the candidate.
function latestRun(values, sha, label, events) {
  return list(values, label).find((run) =>
    run.head_sha === sha && run.head_branch === branch && events.includes(run.event));
}

function green(run) {
  return run?.status === 'completed' && run.conclusion === 'success';
}

function timestamp(value) {
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error('Invalid release or workflow timestamp');
  return result;
}

// Both limits are optional and off by default (0): an eligible release is never delayed.
export function settings(env) {
  const number = (value) => (value == null || value === '' ? 0 : Number(value));
  return { minHours: number(env.MIN_GREEN_HOURS), maxPerDay: number(env.MAX_RELEASES_PER_DAY) };
}

export function evaluate({ snapshot, now, minHours, maxPerDay, tip, releases, openPullRequests, runs }) {
  for (const [name, value] of Object.entries({ MIN_GREEN_HOURS: minHours, MAX_RELEASES_PER_DAY: maxPerDay })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  }

  const { sha, tag, base, version, subjects, files } = snapshot;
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

  const deploy = latestRun(runs('deploy.yml', base), base, 'Deploy', ['push', 'workflow_dispatch']);
  if (!green(deploy)) return waiting('Wait for the previous release Deploy to complete successfully.');
  const ci = latestRun(runs('ci.yml', sha, 'push'), sha, 'CI', ['push']);
  if (!green(ci)) return waiting('The latest push CI on the develop tip must be green.');
  // Manual Nightly checks out the event SHA. A scheduled Nightly can check out a floating develop ref.
  const nightly = latestRun(runs('nightly.yml', sha, 'workflow_dispatch'), sha, 'Nightly', ['workflow_dispatch']);
  if (!green(nightly)) return waiting('The latest manual Nightly on the exact develop tip must be green.');
  if (!Number.isSafeInteger(nightly.id) || nightly.id < 1) throw new Error('Invalid Nightly run ID');
  const greenFor = now - Math.max(timestamp(ci.updated_at), timestamp(nightly.updated_at));
  if (greenFor < minHours * 3_600_000) return waiting(`CI and Nightly must be green for ${minHours} hour(s).`);
  if (tip() !== sha) return waiting('develop moved while evaluating the candidate. Check the current tip.');

  const kind = subjects.some((subject) => conventionalCommit(subject)?.type === 'feat') ? 'minor' : 'patch';
  const evidence = { sha, base, tag, kind, nightlyRun: nightly.id };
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
    runs(workflow, sha, event) {
      const query = new URLSearchParams({ branch, head_sha: sha, per_page: '30' });
      if (event) query.set('event', event);
      return api(`actions/workflows/${workflow}/runs?${query}`).workflow_runs;
    },
  };
}

function format(result, repo) {
  if (result.state === 'waiting') return `## Release candidate\n\n${result.reason}\n`;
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
