#!/usr/bin/env node
// Points this clone at the versioned hooks folder (.githooks). Local config only; idempotent.
// Additive only: it never replaces an existing hook configuration. If core.hooksPath is already set in any
// scope, or .git/hooks holds active hooks, it changes nothing, exits non-zero and explains how to chain
// .githooks/commit-msg from the hooks already in use.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const hooksPath = '.githooks';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return '';
  }
};

const top = git('rev-parse', '--show-toplevel');
const current = tryGit('-C', top, 'config', '--show-origin', '--get', 'core.hooksPath');
const value = tryGit('-C', top, 'config', '--get', 'core.hooksPath');

function refuse(reason) {
  console.error(`install-git-hooks: refusing to change core.hooksPath in ${top}: ${reason}`);
  console.error('Nothing was changed. To add the subject checks to your existing hooks, call');
  console.error(`  "${top}/.githooks/commit-msg" "$1" || exit 1`);
  console.error('from the commit-msg hook you already use.');
  process.exit(1);
}

if (value === hooksPath) {
  console.log(`core.hooksPath already set to ${hooksPath} in ${top}; nothing to do.`);
  process.exit(0);
}
if (value) {
  refuse(`it is already set (${current.replace(/\s+/, ' ')}).`);
}

const defaultHooks = path.resolve(top, tryGit('-C', top, 'rev-parse', '--git-path', 'hooks'));
const active = fs.existsSync(defaultHooks)
  ? fs.readdirSync(defaultHooks).filter((name) => !name.endsWith('.sample'))
  : [];
if (active.length > 0) {
  refuse(`${defaultHooks} has active hooks (${active.join(', ')}) that core.hooksPath would bypass.`);
}

git('-C', top, 'config', '--local', 'core.hooksPath', hooksPath);
console.log(`core.hooksPath: (unset) -> ${hooksPath} in ${top}`);
