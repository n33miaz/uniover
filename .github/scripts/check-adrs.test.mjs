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

test('closes a code fence only with a matching fence', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n\n| [0001](0001-example.md) |\n',
    adr: [
      '````markdown',
      '```',
      '~~~~',
      '```` not-a-closing-fence',
      '[Inside](inside-fence.md)',
      '````',
      '[Outside](outside-fence.md)',
      '',
    ].join('\n'),
  });
  assert.deepEqual(checkAdrs(adr), [
    '0001-example.md: broken relative link outside-fence.md',
  ]);
});

test('checks reference-style link destinations', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n\n| [0001][first] |\n\n[first]: <0001-example.md> "First"\n',
    adr: '[Missing][gone]\n\n[gone]: missing-reference.md\n\nNote[^1].\n\n[^1]: Footnote text.\n',
  });
  assert.deepEqual(checkAdrs(adr), [
    '0001-example.md: broken relative link missing-reference.md',
  ]);
});

test('accepts links to existing directories', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n\n| [0001](0001-example.md) |\n',
    adr: '[Contracts](../contracts/) and [missing](../nowhere/)\n',
  });
  fs.mkdirSync(path.join(adr, '..', 'contracts'));
  assert.deepEqual(checkAdrs(adr), [
    '0001-example.md: broken relative link ../nowhere/',
  ]);
});

test('matches index targets by resolved path', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n\n| [0001](../other/0001-example.md) |\n',
    adr: 'Example\n',
  });
  fs.mkdirSync(path.join(adr, '..', 'other'));
  fs.writeFileSync(path.join(adr, '..', 'other', '0001-example.md'), 'Other\n');
  assert.deepEqual(checkAdrs(adr), [
    'ADR 0001-example.md is missing from adr/README.md',
  ]);
});

test('reports a link that goes through a file', () => {
  const adr = syntheticAdr({
    readme: '# ADRs\n\n| [0001](0001-example.md) |\n',
    adr: '[Through](0001-example.md/inner.md)\n',
  });
  assert.deepEqual(checkAdrs(adr), [
    '0001-example.md: broken relative link 0001-example.md/inner.md',
  ]);
});
