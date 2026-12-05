import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkAdrs } from './check-adrs.mjs';

function syntheticAdr(contents = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uniover-adrs-'));
  fs.mkdirSync(path.join(root, 'adr'));
  fs.writeFileSync(path.join(root, 'adr', 'README.md'), contents.readme || '# ADRs\n');
  if (contents.adr) {
    fs.writeFileSync(path.join(root, 'adr', contents.adrName || '0001-example.md'), contents.adr);
  }
  return path.join(root, 'adr');
}

test('passes on the real ADR index', () => {
  assert.deepEqual(checkAdrs(path.resolve('adr')), []);
});

test('fails on a synthetic broken relative link', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n\n| [0001](0001-example.md) |\n',
    adr: '[Missing](missing-file.md)\n',
  });
  assert.ok(checkAdrs(adr).some((issue) => issue.includes('broken relative link missing-file.md')));
});

test('fails on synthetic duplicate numbering', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n',
  });
  fs.writeFileSync(path.join(adr, '0001-first.md'), 'First\n');
  fs.writeFileSync(path.join(adr, '0001-second.md'), 'Second\n');
  assert.ok(checkAdrs(adr).some((issue) => issue.includes('duplicate ADR number 0001')));
});

test('fails on a synthetic ADR missing from the index', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n',
    adr: 'Example\n',
  });
  assert.ok(checkAdrs(adr).some((issue) => issue.includes('missing from adr/README.md')));
});
