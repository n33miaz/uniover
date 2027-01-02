#!/usr/bin/env node
// Release gate of the phone app: a release stops when the site still offers an app without product changes that are
// already merged. The published app is a file of a fixed release, so only a change of app.json brings a newer one.
//
//   node .github/scripts/app-release-gate.mjs        (from the root of a checkout with the whole history)
//
// The commit of the published build comes from `source` in apps/web/public/instalar/app.json, whose release is named
// app-android-<commit>. A build whose commit is not in the history of HEAD cannot be compared, and stops the release too.
//
// Input (environment variable):
//   STALE_APP_REASON   why this release goes out with the older app. With a reason the gate only warns, and the log of the
//                      run, which is public, keeps it. In the Deploy it is the input stale_app_reason of a manual run:
//                      gh workflow run deploy.yml --ref <production branch> -f stale_app_reason="<reason>"
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const OFFER = 'apps/web/public/instalar/app.json';

/** What goes into the app: everything of apps/mobile but the tests, the tools that measure or compare it and the texts. */
const PRODUCT = [
  'apps/mobile',
  ...[
    '**/*.md',
    '**/.gitignore',
    'parity/**',
    'tests/**',
    'tools/**',
    'android/app/src/test/**',
    'android/app/src/androidTest/**',
  ].map((path) => `:(exclude,glob)apps/mobile/${path}`),
];

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function succeeds(...args) {
  try {
    git(...args);
    return true;
  } catch {
    return false;
  }
}

/** Why the published app is not the one of HEAD, in one sentence and the commits it misses; `null` when it is. */
function problem() {
  const { source } = JSON.parse(readFileSync(OFFER, 'utf8')).android;
  const built = /\/releases\/download\/app-android-([0-9a-f]{7,40})\//.exec(source)?.[1];
  if (!built) return { text: `${OFFER} does not name the commit of the published app: ${source}`, missing: [] };
  if (!succeeds('merge-base', '--is-ancestor', `${built}^{commit}`, 'HEAD')) {
    return { text: `the commit ${built} of the published app is not in the history of this release.`, missing: [] };
  }
  const log = git('log', '--reverse', '--abbrev=9', '--format=%h %s', `${built}..HEAD`, '--', ...PRODUCT);
  if (!log) return null;
  const missing = log.split('\n');
  const count = missing.length === 1 ? '1 commit' : `${missing.length} commits`;
  return { text: `the published app is the build of ${built} and misses ${count} of apps/mobile:`, missing };
}

/** One annotation of the log, whatever the text has. */
const annotation = (level, lines) =>
  `::${level}::${lines.join('\n').replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`;

const found = problem();
const reason = (process.env.STALE_APP_REASON ?? '').replace(/\s+/g, ' ').trim();
if (!found) {
  console.log('The published phone app is up to date with apps/mobile.');
} else if (reason) {
  console.log(annotation('warning', [`release with an older phone app. Reason: ${reason}`, found.text, ...found.missing]));
} else {
  console.log(
    annotation('error', [
      found.text,
      ...found.missing,
      `Publish the newest app (change ${OFFER}), or run the Deploy by hand with the input stale_app_reason.`,
    ]),
  );
  process.exitCode = 1;
}
if (found && process.env.GITHUB_STEP_SUMMARY) {
  const list = found.missing.map((commit) => `    ${commit}\n`).join('');
  const end = reason ? '\nReleased by exception; the reason is in the log.\n' : '';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Phone app: ${found.text}\n\n${list}${end}`);
}
