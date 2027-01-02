import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./app-release-gate.mjs', import.meta.url));
const made = [];
let repo;

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

function commit(subject, ...paths) {
  for (const path of paths) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), subject);
  }
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', subject);
  return git('rev-parse', 'HEAD');
}

/** The site offers the build of `tag`. */
function offer(tag) {
  const source = `https://github.com/owner/repo/releases/download/${tag}/uniover-app.apk`;
  const path = 'apps/web/public/instalar/app.json';
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), JSON.stringify({ android: { source } }));
  git('add', '-A');
  git('commit', '-q', '-m', 'chore(web): offer the newest android app');
}

function run(reason) {
  const env = { ...process.env, STALE_APP_REASON: reason ?? '', GITHUB_STEP_SUMMARY: '' };
  const { status, stdout, stderr } = spawnSync(process.execPath, [script], { cwd: repo, env, encoding: 'utf8' });
  return { status, output: stdout + stderr };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'app-release-gate-'));
  made.push(repo);
  git('init', '-q', '-b', 'develop');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
});
after(() => made.forEach((path) => rmSync(path, { recursive: true, force: true })));

const MAIN = 'apps/mobile/android/app/src/main/java/App.java';

test('app up to date: the release goes on', () => {
  const built = commit('fix(app): first', MAIN);
  offer(`app-android-${built.slice(0, 9)}`);
  commit('fix(web): another area', 'apps/web/src/main.ts');
  const { status, output } = run();
  assert.equal(status, 0, output);
  assert.match(output, /up to date/);
});

test('what does not go into the app does not hold a release', () => {
  const built = commit('fix(app): first', MAIN);
  offer(`app-android-${built.slice(0, 9)}`);
  commit(
    'test(app): only tests, tools and texts',
    'apps/mobile/README.md',
    'apps/mobile/.gitignore',
    'apps/mobile/tests/rules.test.mjs',
    'apps/mobile/tools/app-speed.mjs',
    'apps/mobile/parity/run.mjs',
    'apps/mobile/android/app/src/test/java/AppTest.java',
    'apps/mobile/android/app/src/androidTest/java/AppDeviceTest.java',
  );
  assert.equal(run().status, 0);
});

test('app behind: stops and names each missing commit, and no other', () => {
  const built = commit('fix(app): first', MAIN);
  offer(`app-android-${built.slice(0, 9)}`);
  const second = commit('fix(app): second 100%', MAIN);
  commit('docs(app): a text', 'apps/mobile/README.md');
  const third = commit('feat(app): third', 'apps/mobile/www/offline.html');
  const { status, output } = run();
  assert.equal(status, 1);
  assert.match(output, /^::error::.*2 commits/m);
  // The list is part of the annotation, where a percent sign has to be escaped.
  assert.ok(output.includes(`%0A${second.slice(0, 9)} fix(app): second 100%25`), output);
  assert.ok(output.includes(`%0A${third.slice(0, 9)} feat(app): third`), output);
  assert.doesNotMatch(output, /a text|first|offer the newest/);
  assert.match(output, /stale_app_reason/);
});

test('a dependency or build file of the app counts as product', () => {
  const built = commit('fix(app): first', MAIN);
  offer(`app-android-${built.slice(0, 9)}`);
  commit('build(app): raise a dependency', 'apps/mobile/package-lock.json');
  assert.equal(run().status, 1);
});

test('unknown commit: stops', () => {
  commit('fix(app): first', MAIN);
  offer('app-android-0123456789abcdef');
  const { status, output } = run();
  assert.equal(status, 1);
  assert.match(output, /^::error::.*0123456789abcdef/m);
});

test('a commit outside the history of the release is unknown too', () => {
  commit('fix(app): first', MAIN);
  git('checkout', '-q', '-b', 'side');
  const side = commit('fix(app): on a branch', MAIN);
  git('checkout', '-q', 'develop');
  offer(`app-android-${side.slice(0, 9)}`);
  const { status, output } = run();
  assert.equal(status, 1);
  assert.match(output, new RegExp(`^::error::.*${side.slice(0, 9)}`, 'm'));
});

test('an address that names no commit: stops', () => {
  commit('fix(app): first', MAIN);
  offer('app-android-preview');
  const { status, output } = run();
  assert.equal(status, 1);
  assert.match(output, /^::error::.*app-android-preview/m);
});

test('exception: a reason lets the release go on and is told, with the missing commits', () => {
  const built = commit('fix(app): first', MAIN);
  offer(`app-android-${built.slice(0, 9)}`);
  commit('fix(app): second', MAIN);
  const { status, output } = run('the app waits\n::error::for a device');
  assert.equal(status, 0, output);
  // One line: a reason never becomes a command of the log.
  assert.match(output, /^::warning::.*the app waits ::error::for a device/m);
  assert.match(output, /fix\(app\): second/);
  assert.doesNotMatch(output, /^::error::/m);
});

test('exception: blank is no reason', () => {
  const built = commit('fix(app): first', MAIN);
  offer(`app-android-${built.slice(0, 9)}`);
  commit('fix(app): second', MAIN);
  assert.equal(run('  \n ').status, 1);
});

test('the Deploy runs it where the version of a release is validated, before anything is published', () => {
  const workflow = readFileSync(new URL('../workflows/deploy.yml', import.meta.url), 'utf8');
  const gate = workflow.slice(workflow.indexOf('\n  gate:\n'), workflow.indexOf('\n  image:\n'));
  const step = gate.split(/\n(?= {6}- )/).find((text) => text.includes('app-release-gate.mjs'));
  assert.ok(step);
  assert.match(step, /if: steps\.new\.outputs\.publish == 'true' && steps\.new\.outputs\.kind == 'release'\n/);
  assert.match(step, /STALE_APP_REASON: \$\{\{ inputs\.stale_app_reason \}\}\n/);
  assert.match(step, /run: node \.github\/scripts\/app-release-gate\.mjs\n/);
  const at = (text) => gate.indexOf(text);
  assert.ok(at('release-version.mjs --verify') < at('app-release-gate.mjs'));
  assert.ok(at('app-release-gate.mjs') < at('nightly-gate.sh\n'));
  assert.match(workflow, /\n {6}stale_app_reason:\n {8}description: .+\n {8}type: string\n/);
});
