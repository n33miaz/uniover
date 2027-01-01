import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { definesTests, problems, reportedFiles, split, testFiles } from './agent-windows-parts.mjs';

const script = fileURLToPath(new URL('./agent-windows-parts.mjs', import.meta.url));
const agentDir = fileURLToPath(new URL('../../apps/agent', import.meta.url));
const files = ['tests/test_a.py', 'tests/test_b.py', 'tests/test_c.py', 'tests/test_d.py'];
const reportOf = (...paths) =>
  `<testsuite>${paths.map((path) => `<testcase classname="${path.slice(0, -3).replaceAll('/', '.')}" name="test_x" time="1" />`).join('')}</testsuite>`;
const good = () => [
  { part: 1, total: 2, files: files.slice(0, 2), report: reportOf(...files.slice(0, 2)) },
  { part: 2, total: 2, files: files.slice(2), report: reportOf(...files.slice(2)) },
];

describe('split', () => {
  test('puts every real test file in exactly one part', () => {
    const real = testFiles(agentDir);
    assert.ok(real.length > 100);
    const parts = split(real, 3);
    assert.equal(parts.length, 3);
    assert.deepEqual(parts.flat().sort(), real);
    assert.ok(parts.every((part) => part.length > 0));
  });

  test('balances by time, takes a file nobody listed and does not depend on the order', () => {
    const weights = { 'tests/test_a.py': 100, 'tests/test_gone.py': 500 };
    const parts = split(files, 2, weights);
    assert.deepEqual(parts, [['tests/test_a.py'], files.slice(1)]);
    assert.deepEqual(split([...files].reverse(), 2, weights), parts);
  });
});

describe('reported files', () => {
  test('reads test functions, classes and a file skipped as a whole', () => {
    const xml = '<testcase classname="tests.test_a" name="test_x[a&gt;b]" time="1">' +
      '<testcase classname="tests.test_b.TestThing" name="test_y" />' +
      '<testcase classname="" name="tests.test_c" time="0">' +
      '<testcase classname="tests.test_other" name="test_z" />';
    assert.deepEqual(reportedFiles(xml, files), [...files.slice(0, 3), 'unknown: tests.test_other']);
  });
});

describe('problems of a run', () => {
  test('finds none when each file ran in one part', () => assert.deepEqual(problems(files, good()), []));

  test('names a file in no part and a file in two', () => {
    const parts = good();
    parts[1].files = ['tests/test_b.py', 'tests/test_c.py'];
    parts[1].report = reportOf(...parts[1].files);
    const found = problems(files, parts);
    assert.ok(found.includes('in no part: tests/test_d.py'));
    assert.ok(found.includes('in more than one part: tests/test_b.py (1, 2)'));
  });

  test('refuses a part without manifest, without report or without a test of one of its files', () => {
    assert.match(problems(files, good().slice(0, 1)).join('\n'), /one manifest for each of 2 parts, got: 1\n/);
    assert.match(problems(files, []).join('\n'), /got: none/);
    const parts = good();
    parts[0].report = null;
    parts[1].report = reportOf(files[2], files[0]);
    assert.deepEqual(problems(files, parts), [
      'part 1 sent no report',
      'part 2 reported no test of tests/test_d.py',
      'part 2 reported a test outside its files: tests/test_a.py',
    ]);
  });
});

describe('helper files', () => {
  test('are the ones with no test, and only they may be missing from the reports', () => {
    for (const source of ['def test_a():\n    pass', '    async def test_a(self):', 'class TestThing:', 'from tests.support import test_a']) {
      assert.ok(definesTests(source), source);
    }
    assert.ok(!definesTests('"""Shared helpers."""\nimport pytest\n\ndef make_test_desktop():\n    pass\n'));
    const parts = good();
    parts[1].report = reportOf(files[2]);
    assert.deepEqual(problems(files, parts, new Set([files[3]])), []);
  });
});

describe('command line', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-parts-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tests', 'nested'), { recursive: true });
  for (const name of ['test_a.py', 'nested/test_b.py', 'helper_test.py', 'support.py']) writeFileSync(join(root, 'tests', name), name === 'support.py' ? '' : 'def test_x():\n    pass\n');

  test('plans the parts and checks their reports', () => {
    const out = join(root, 'parts');
    for (const part of ['1', '2']) execFileSync(process.execPath, [script, 'plan', '--part', part, '--total', '2', '--out', out], { cwd: root });
    const check = () => spawnSync(process.execPath, [script, 'check', '--dir', out], { cwd: root, encoding: 'utf8' });
    assert.match(check().stderr, /part 1 sent no report/);
    for (const part of [1, 2]) {
      const planned = readFileSync(join(out, `part-${part}.files.txt`), 'utf8').split('\n').filter(Boolean);
      writeFileSync(join(out, `part-${part}.xml`), reportOf(...planned));
    }
    assert.equal(check().status, 0, check().stderr);
    writeFileSync(join(root, 'tests', 'test_new.py'), '');
    assert.match(check().stderr, /in no part: tests\/test_new\.py/);
  });
});

describe('workflow', () => {
  const text = readFileSync(new URL('../workflows/agent-windows.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const gate = text.slice(text.indexOf('\n  agent-windows:\n'), text.indexOf('\n  update-files:\n'));

  test('ends in a job with the name the merge tool reads, which runs and fails when a part did not succeed', () => {
    assert.match(gate, /^ {4}name: agent-windows$/m);
    assert.match(gate, /^ {4}needs: agent-windows-part$/m);
    assert.match(gate, /^ {4}if: always\(\)$/m);
    assert.match(gate, /PARTS_RESULT: \$\{\{ needs\.agent-windows-part\.result \}\}/);
    assert.match(gate, /-cne 'success'\) \{ throw/);
    assert.match(gate, /agent-windows-parts\.mjs check --dir parts/);
    assert.match(gate, /coverage report --fail-under=80/);
  });
});
