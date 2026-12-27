// Unit tests of the Python call graph helpers, with synthetic sources. `check-registries.test.mjs` imports this file,
// so `node --test scripts/check-registries.test.mjs` runs both.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { pythonFunctions, reachable, siblingImports } from './check-registries-python.mjs';

describe('check-registries-python', () => {
  it('reads sync and async top-level functions, and drops module code between them', () => {
    const functions = pythonFunctions([
      'def first(',
      '    setup: Setup,',
      ') -> None:',
      '    one()',
      'LIMIT = other()',
      'async def second() -> None:',
      '    def nested():',
      '        two()',
    ].join('\n'));
    assert.deepEqual([...functions], [
      ['first', 'def first(\n    setup: Setup,\n) -> None:\n    one()'],
      ['second', 'async def second() -> None:\n    def nested():\n        two()'],
    ]);
  });

  it('maps sibling imports to their file, with aliases and comments, and ignores other packages', () => {
    const imports = siblingImports([
      'from uniover_agent.composition.alpha import one, two as renamed',
      'from uniover_agent.composition.beta import (',
      '    three,  # why',
      '    four as other,',
      ')',
      'from uniover_agent.adapters.gamma import five',
    ].join('\n'), 'some/dir');
    assert.deepEqual([...imports], [
      ['one', 'some/dir/alpha.py:one'],
      ['renamed', 'some/dir/alpha.py:two'],
      ['three', 'some/dir/beta.py:three'],
      ['other', 'some/dir/beta.py:four'],
    ]);
  });

  it('follows calls in the same module and through imports, prefers the own function and ends on a cycle', () => {
    const imports = new Map([['shared', 'b.py:shared'], ['alias', 'b.py:target']]);
    const functions = new Map([
      ['a.py:root', { file: 'a.py', body: 'shared()\nalias()\nunknown()', imports }],
      ['a.py:shared', { file: 'a.py', body: 'root()', imports }],
      ['a.py:unused', { file: 'a.py', body: 'root()', imports }],
      ['b.py:shared', { file: 'b.py', body: '', imports: new Map() }],
      ['b.py:target', { file: 'b.py', body: '', imports: new Map() }],
    ]);
    assert.deepEqual([...reachable(functions, 'a.py:root')].sort(), ['a.py:root', 'a.py:shared', 'b.py:target']);
  });
});
