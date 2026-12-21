#!/usr/bin/env node
// Points this clone at the versioned hooks folder (.githooks). Local config only; idempotent.
import { execFileSync } from 'node:child_process';

const hooksPath = '.githooks';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const top = git('rev-parse', '--show-toplevel');
const read = () => {
  try {
    return git('-C', top, 'config', '--local', '--get', 'core.hooksPath');
  } catch {
    return '';
  }
};

const before = read();
if (before === hooksPath) {
  console.log(`core.hooksPath already set to ${hooksPath} in ${top}; nothing to do.`);
} else {
  git('-C', top, 'config', '--local', 'core.hooksPath', hooksPath);
  console.log(`core.hooksPath: ${before || '(unset)'} -> ${read()} in ${top}`);
}
