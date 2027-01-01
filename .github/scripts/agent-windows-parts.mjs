// Splits the test files of the agent into the parts that agent-windows.yml runs at the same time, and checks afterwards that
// the parts ran every file exactly once.
//
//   node agent-windows-parts.mjs plan --part 1 --total 3 --out <folder>   (from apps/agent)
//   node agent-windows-parts.mjs check --dir <folder>                     (from apps/agent)
//
// `plan` writes <folder>/part-N.json (the manifest) and <folder>/part-N.files.txt. `check` reads every manifest and the
// JUnit report part-N.xml beside it.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Seconds per file in a JUnit report of the whole suite. Only a hint for the balance: a file that is missing here still
// enters a part with DEFAULT_SECONDS, and an entry for a file that no longer exists is ignored.
const WEIGHTS = new URL('./agent-windows-weights.json', import.meta.url);
const DEFAULT_SECONDS = 2;

/** The files pytest collects under tests/ with its default patterns, as sorted paths relative to the agent folder. */
export function testFiles(agentDir) {
  return readdirSync(join(agentDir, 'tests'), { recursive: true })
    .map((path) => `tests/${path.replaceAll('\\', '/')}`)
    .filter((path) => /\/(test_[^/]*|[^/]*_test)\.py$/.test(path))
    .sort();
}

/** Longest file first, each into the part with the least time so far. The same input always gives the same parts. */
export function split(files, total, weights = {}) {
  if (!Number.isInteger(total) || total < 1) throw new Error(`invalid number of parts: ${total}`);
  const parts = Array.from({ length: total }, () => ({ seconds: 0, files: [] }));
  const seconds = (file) => weights[file] ?? DEFAULT_SECONDS;
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))) {
    const part = parts.reduce((least, next) => (next.seconds < least.seconds ? next : least));
    part.seconds += seconds(file);
    part.files.push(file);
  }
  return parts.map((part) => part.files.sort());
}

/** The test file of every test case of a JUnit report written by pytest; `files` are the candidates. */
export function reportedFiles(xml, files) {
  const known = new Set(files);
  return [...xml.matchAll(/<testcase\s([^>]*?)\/?>/g)].map(([, attributes]) => {
    const value = (name) => attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? '';
    // A file skipped as a whole has an empty class name, and its dotted path is the name.
    const dotted = (value('classname') || value('name')).split('.');
    for (let length = dotted.length; length > 0; length -= 1) {
      const path = `${dotted.slice(0, length).join('/')}.py`;
      if (known.has(path)) return path;
    }
    return `unknown: ${dotted.join('.')}`;
  });
}

/** Whether a file has a test of its own. A file named like a test can hold only shared helpers, and no report names it. */
export function definesTests(source) {
  return /^\s*(async\s+)?def test|^\s*class Test|^test_\w+\s*=|^from \S+ import .*\btest_/m.test(source);
}

/** Problems of a run: `parts` holds each manifest with the text of its report, or `null` when the part sent none. */
export function problems(files, parts, helpers = new Set()) {
  const found = [];
  const total = parts[0]?.total;
  const numbers = parts.map((part) => part.part).sort((a, b) => a - b);
  if (!total || parts.some((part) => part.total !== total) || numbers.join() !== Array.from({ length: total }, (_, i) => i + 1).join()) {
    found.push(`expected one manifest for each of ${total ?? '?'} parts, got: ${numbers.join(', ') || 'none'}`);
  }
  const owners = new Map(files.map((file) => [file, []]));
  for (const { part, files: planned, report } of parts) {
    for (const file of planned) {
      if (!owners.has(file)) found.push(`part ${part} lists a file that does not exist: ${file}`);
      owners.get(file)?.push(part);
    }
    if (report === null) {
      found.push(`part ${part} sent no report`);
      continue;
    }
    const ran = new Set(reportedFiles(report, files));
    for (const file of planned) if (!ran.has(file) && !helpers.has(file)) found.push(`part ${part} reported no test of ${file}`);
    for (const file of ran) if (!planned.includes(file)) found.push(`part ${part} reported a test outside its files: ${file}`);
  }
  for (const [file, in_] of owners) {
    if (in_.length === 0) found.push(`in no part: ${file}`);
    if (in_.length > 1) found.push(`in more than one part: ${file} (${in_.join(', ')})`);
  }
  return found;
}

function readParts(dir) {
  return readdirSync(dir)
    .filter((name) => /^part-\d+\.json$/.test(name))
    .sort()
    .map((name) => {
      const manifest = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const report = join(dir, name.replace(/json$/, 'xml'));
      return { ...manifest, report: existsSync(report) ? readFileSync(report, 'utf8') : null };
    });
}

function main([command, ...rest]) {
  const option = (name) => {
    const at = rest.indexOf(`--${name}`);
    if (at < 0 || !rest[at + 1]) throw new Error(`missing --${name}`);
    return rest[at + 1];
  };
  const files = testFiles(process.cwd());
  if (files.length === 0) throw new Error('no test file found: run from apps/agent');
  if (command === 'plan') {
    const [part, total, out] = [Number(option('part')), Number(option('total')), option('out')];
    const planned = split(files, total, JSON.parse(readFileSync(WEIGHTS, 'utf8')))[part - 1];
    if (!planned?.length) throw new Error(`part ${part} of ${total} has no file`);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `part-${part}.json`), `${JSON.stringify({ part, total, files: planned })}\n`);
    writeFileSync(join(out, `part-${part}.files.txt`), `${planned.join('\n')}\n`);
    console.log(`part ${part} of ${total}: ${planned.length} of ${files.length} test files`);
  } else if (command === 'check') {
    const parts = readParts(option('dir'));
    const helpers = new Set(files.filter((file) => !definesTests(readFileSync(file, 'utf8'))));
    const found = problems(files, parts, helpers);
    if (found.length) throw new Error(`the parts did not run every test file exactly once:\n${found.join('\n')}`);
    console.log(`${files.length} test files, each in exactly one of ${parts.length} parts`);
  } else {
    throw new Error(`unknown command: ${command}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
