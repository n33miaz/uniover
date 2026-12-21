// Run: node --test scripts/install-git-hooks.test.mjs
// Each case uses a throwaway repository in the OS temp folder with isolated global and system git config.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const installer = path.join(path.dirname(fileURLToPath(import.meta.url)), 'install-git-hooks.mjs');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-git-hooks-'));
  const repo = path.join(dir, 'repo');
  const globalConfig = path.join(dir, 'global.gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { env, encoding: 'utf8' });
  fs.mkdirSync(repo);
  assert.equal(git('init', '-q').status, 0);
  const install = () => spawnSync(process.execPath, [installer], { cwd: repo, env, encoding: 'utf8' });
  const hooksPath = () => git('config', '--get', 'core.hooksPath').stdout.trim();
  const localHooksPath = () => git('config', '--local', '--get', 'core.hooksPath').stdout.trim();
  return { repo, globalConfig, env, git, install, hooksPath, localHooksPath };
}

function writeHook(dir, name, body) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
}

test('sets .githooks when no hook configuration exists', () => {
  const s = sandbox();
  const r = s.install();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.localHooksPath(), '.githooks');
});

test('is a no-op when .githooks is already configured', () => {
  const s = sandbox();
  s.git('config', '--local', 'core.hooksPath', '.githooks');
  const r = s.install();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.localHooksPath(), '.githooks');
});

test('refuses to replace an existing local core.hooksPath', () => {
  const s = sandbox();
  s.git('config', '--local', 'core.hooksPath', 'docs/ferramentas/hooks');
  const r = s.install();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refus/i);
  assert.equal(s.localHooksPath(), 'docs/ferramentas/hooks');
});

test('refuses to shadow a core.hooksPath set in global config', () => {
  const s = sandbox();
  fs.writeFileSync(s.globalConfig, '[core]\n\thooksPath = /shared/hooks\n');
  const r = s.install();
  assert.notEqual(r.status, 0);
  assert.equal(s.localHooksPath(), '');
  assert.equal(s.hooksPath(), '/shared/hooks');
});

test('refuses to bypass active hooks in .git/hooks', () => {
  const s = sandbox();
  writeHook(path.join(s.repo, '.git', 'hooks'), 'pre-commit', 'exit 0');
  const r = s.install();
  assert.notEqual(r.status, 0);
  assert.equal(s.localHooksPath(), '');
});

test('existing author check still rejects a wrong author after install', () => {
  const s = sandbox();
  const hooks = path.join(s.repo, 'local-hooks');
  writeHook(hooks, 'pre-commit', '[ "$(git var GIT_AUTHOR_IDENT | sed -e \'s/.*<\\(.*\\)>.*/\\1/\')" = owner@example.com ] || exit 1');
  s.git('config', '--local', 'core.hooksPath', 'local-hooks');
  s.install();
  assert.equal(s.localHooksPath(), 'local-hooks');
  fs.writeFileSync(path.join(s.repo, 'a.txt'), 'a\n');
  s.git('add', 'a.txt');
  const r = s.git('commit', '-q', '-m', 'chore: add a');
  assert.notEqual(r.status, 0, 'commit by the wrong author must be rejected');
});
